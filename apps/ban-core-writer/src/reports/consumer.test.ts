import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'

import { createReportWriteConsumer } from './consumer.js'
import { reportPublications } from './rabbitmq.js'

const broker = (confirmed = true): PublishBroker => ({
  config: {
    publications: Object.fromEntries(
      Object.values(reportPublications).map((name) => [
        name,
        { confirm: confirmed, options: { mandatory: true, persistent: true } },
      ]),
    ),
  },
  publish: vi.fn(async () => {
    const session = Object.assign(new EventEmitter(), { abort() {} })
    setImmediate(() => session.emit('success'))
    return session
  }),
})

describe('report write acknowledgements', () => {
  it('acknowledges only after persistence succeeds', async () => {
    const order: string[] = []
    const persist = async () => {
      order.push('commit')
    }
    await createReportWriteConsumer(persist, broker())({}, 0, () => {
      order.push('ack')
    })
    expect(order).toEqual(['commit', 'ack'])
  })
  it('retries failed writes and dead-letters after three failed retries', async () => {
    const rabbit = broker()
    const persist = async () => {
      throw new Error('test database unavailable')
    }
    const ack = vi.fn()
    await createReportWriteConsumer(persist, rabbit)({}, 0, ack)
    expect(rabbit.publish).toHaveBeenLastCalledWith(
      reportPublications.retry,
      {},
      { options: { headers: { 'x-report-writer-attempt': 1 } } },
    )
    await createReportWriteConsumer(persist, rabbit)({}, 3, ack)
    expect(rabbit.publish).toHaveBeenLastCalledWith(
      reportPublications.failed,
      {},
      { options: { headers: { 'x-report-writer-attempt': 4 } } },
    )
  })
  it('retains the original when recovery cannot be confirmed', async () => {
    const ack = vi.fn()
    await createReportWriteConsumer(async () => {
      throw new Error('unavailable')
    }, broker(false))({}, 0, ack)
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
  it('does not republish a committed report if the acknowledgement transport fails', async () => {
    const rabbit = broker()
    const consumer = createReportWriteConsumer(async () => {}, rabbit)
    await expect(
      consumer({}, 0, () => {
        throw new Error('ACK transport')
      }),
    ).rejects.toThrow()
    expect(rabbit.publish).not.toHaveBeenCalled()
  })
  it('does not acknowledge terminal failures if their database status cannot be saved', async () => {
    const rabbit = broker()
    const ack = vi.fn()
    const fail = async () => {
      throw new Error('test database unavailable')
    }
    await createReportWriteConsumer(fail, rabbit, fail)({}, 3, ack)
    expect(rabbit.publish).not.toHaveBeenCalled()
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
})
