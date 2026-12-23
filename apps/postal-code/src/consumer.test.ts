import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createPostalConsumer } from './consumer.js'
import { InvalidPostalMessage } from './enrichment.js'
import { publications } from './rabbitmq.config.js'

const fixture = () => {
  const sessions: EventEmitter[] = []
  const broker = {
    config: {
      publications: Object.fromEntries(
        Object.values(publications).map((name) => [
          name,
          {
            confirm: true,
            options: { mandatory: true, persistent: true },
          },
        ]),
      ),
    },
    publish: vi.fn(async (_name: string, _content: unknown, _options?: unknown) => {
      const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
      sessions.push(session)
      return session
    }),
  }
  return { broker, sessions, ack: vi.fn(), report: vi.fn() }
}
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 30 && !condition(); i++) await Promise.resolve()
  expect(condition()).toBe(true)
}

describe('postal consumer publication and recovery', () => {
  it('acknowledges only after the enriched publication is routed and confirmed', async () => {
    const test = fixture()
    const output = { id: 'fictive', rows: [] }
    const task = createPostalConsumer(async () => output, test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0].slice(0, 2)).toEqual([publications.enriched, output])
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('sends technical failures to a confirmed delayed retry', async () => {
    const test = fixture()
    const input = { id: 'fictive' }
    const task = createPostalConsumer(async () => {
      throw new Error('private SQL')
    }, test.broker)(input, 1, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish).toHaveBeenCalledWith(publications.retry, input, {
      options: { headers: { 'postal-code-attempts': 2 } },
    })
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    ['invalid-input', new InvalidPostalMessage(), 0],
    ['retry-exhausted', new Error('offline'), 3],
  ] as const)(
    'quarantines %s without announcing enrichment success',
    async (reason, error, attempts) => {
      const test = fixture()
      const task = createPostalConsumer(
        async () => {
          throw error
        },
        test.broker,
        test.report,
      )({}, attempts, test.ack)
      await until(() => test.sessions.length === 1)
      expect(test.broker.publish.mock.calls[0].slice(0, 2)).toEqual([
        publications.failed,
        { reason, original: {} },
      ])
      test.sessions[0].emit('success')
      await task
      expect(test.report).toHaveBeenCalledExactlyOnceWith('quarantine-confirmed')
      expect(test.ack).toHaveBeenCalledExactlyOnceWith()
    },
  )

  it.each(['success', 'return'])(
    'keeps undecodable bytes until quarantine confirmation (%s)',
    async (event) => {
      const test = fixture()
      const bytes = Buffer.from([255, 123])
      const enrich = vi.fn()
      const task = createPostalConsumer(enrich, test.broker)(bytes, 0, test.ack)
      await until(() => test.sessions.length === 1)
      expect(enrich).not.toHaveBeenCalled()
      expect(test.broker.publish.mock.calls[0].slice(0, 2)).toEqual([
        publications.failed,
        { reason: 'invalid-content', originalBase64: bytes.toString('base64') },
      ])
      expect(test.ack).not.toHaveBeenCalled()
      test.sessions[0].emit(event)
      await task
      if (event === 'success') expect(test.ack).toHaveBeenCalledExactlyOnceWith()
      else
        expect(test.ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
          strategy: 'nack',
          requeue: true,
          defer: 5000,
        })
    },
  )

  it('requeues the original if retry publication is returned as unroutable', async () => {
    const test = fixture()
    const task = createPostalConsumer(async () => {
      throw new Error('offline')
    }, test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('return')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
  })

  it('retries a failed success publication without acknowledging it prematurely', async () => {
    const test = fixture()
    const task = createPostalConsumer(async () => ({}), test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('error', new Error('broker lost'))
    await until(() => test.sessions.length === 2)
    expect(test.broker.publish.mock.calls[1][0]).toBe(publications.retry)
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[1].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('does not republish if the acknowledgement callback fails', async () => {
    const test = fixture()
    test.ack.mockImplementation(() => {
      throw new Error('synthetic ACK error')
    })
    const task = createPostalConsumer(async () => ({}), test.broker)({}, 0, test.ack)
    const assertion = expect(task).rejects.toThrow('synthetic ACK error')
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('success')
    await assertion
    expect(test.broker.publish).toHaveBeenCalledTimes(1)
  })
})
