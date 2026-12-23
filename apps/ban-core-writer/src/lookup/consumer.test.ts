import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { createLookupConsumer } from './consumer.js'
import { InvalidLookupInput } from './contracts.js'
import { lookupPublications } from './rabbitmq.config.js'

const fixture = () => {
  const sessions: EventEmitter[] = []
  const broker = {
    config: {
      publications: Object.fromEntries(
        Object.values(lookupPublications).map((name) => [
          name,
          { confirm: true, options: { mandatory: true, persistent: true } },
        ]),
      ),
    },
    publish: vi.fn(async (_name: string, _content: unknown) => {
      const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
      sessions.push(session)
      return session
    }),
  }
  return { broker, sessions, ack: vi.fn() }
}
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 30 && !condition(); i++) await Promise.resolve()
  expect(condition()).toBe(true)
}
describe('lookup writer acknowledgements and recovery', () => {
  it('acknowledges only after coherent publication completes', async () => {
    const test = fixture()
    let complete = () => {}
    const task = createLookupConsumer(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve
        }),
      test.broker,
    )({}, 0, test.ack)
    expect(test.ack).not.toHaveBeenCalled()
    complete()
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })
  it('retries even if the publisher rejects without a reason', async () => {
    const test = fixture()
    const task = createLookupConsumer(() => Promise.reject(), test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0]?.[0]).toBe(lookupPublications.retry)
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })
  it('requires confirmed retry before ACK after a technical failure', async () => {
    const test = fixture(),
      task = createLookupConsumer(async () => {
        throw new Error('synthetic write failure')
      }, test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0]?.[0]).toBe(lookupPublications.retry)
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })
  it('quarantines invalid data and exhausted retries, without reporting publication success', async () => {
    for (const [error, count] of [
      [new InvalidLookupInput(), 0],
      [new Error('synthetic'), 3],
    ] as const) {
      const test = fixture(),
        task = createLookupConsumer(async () => {
          throw error
        }, test.broker)({}, count, test.ack)
      await until(() => test.sessions.length === 1)
      expect(test.broker.publish.mock.calls[0]?.[0]).toBe(lookupPublications.failed)
      test.sessions[0].emit('success')
      await task
    }
  })
  it('keeps the original unacknowledged when retry publication is unroutable', async () => {
    const test = fixture(),
      task = createLookupConsumer(async () => {
        throw new Error('synthetic')
      }, test.broker)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('return')
    await task
    expect(test.ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
    expect(test.ack).not.toHaveBeenCalledWith()
  })
})
