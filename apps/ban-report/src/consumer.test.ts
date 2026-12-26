import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { createEventConsumer, listenForEvents } from './consumer.js'
import { EventConflict } from './event.js'

const event = {
  schemaVersion: 1 as const,
  eventId: 'fictional',
  producer: 'test',
  type: 'operation.changed',
  severity: 'info' as const,
  occurredAt: '2026-01-01T00:00:00Z',
}
it('acknowledges only after durable persistence', async () => {
  const order: string[] = []
  const append = vi.fn(async () => {
    order.push('persisted')
    return { id: 'x', createdAt: 'now', duplicate: false }
  })
  await createEventConsumer({ append }, { retry: vi.fn(), failed: vi.fn() })(event, 0, () =>
    order.push('ack'),
  )
  expect(order).toEqual(['persisted', 'ack'])
})
it('does not acknowledge persistence failures as successes', async () => {
  const append = vi.fn().mockRejectedValue(new Error('storage unavailable'))
  const retry = vi.fn().mockRejectedValue(new Error('publication unavailable'))
  const ack = vi.fn()
  await createEventConsumer({ append }, { retry, failed: vi.fn() })(event, 0, ack)
  expect(retry).toHaveBeenCalledWith(event, 1)
  expect(ack).toHaveBeenCalledWith(expect.any(Error))
})
it('quarantines conflicts and invalid inputs without retrying writes', async () => {
  const append = vi.fn().mockRejectedValue(new EventConflict())
  const failed = vi.fn().mockResolvedValue(undefined),
    retry = vi.fn(),
    ack = vi.fn()
  const consume = createEventConsumer({ append }, { retry, failed })
  await consume(event, 0, ack)
  await consume({}, 0, ack)
  expect(failed.mock.calls).toEqual([
    ['identity-conflict', event],
    ['invalid-event', undefined],
  ])
  expect(retry).not.toHaveBeenCalled()
})
it('bounds retries and confirms recovery before ACK', async () => {
  const order: string[] = []
  const failed = vi.fn(async () => {
    order.push('failure-durable')
  })
  await createEventConsumer(
    { append: vi.fn().mockRejectedValue(new Error()) },
    { retry: vi.fn(), failed },
  )(event, 3, () => order.push('ack'))
  expect(order).toEqual(['failure-durable', 'ack'])
})

it('confirms quarantine for undecodable JSON and requeues if the transfer fails', async () => {
  const subscription = Object.assign(new EventEmitter(), {
    name: 'reportCollect',
    cancel: async () => {},
  })
  const append = vi.fn(),
    retry = vi.fn(),
    ack = vi.fn()
  let confirm!: () => void
  const confirmation = new Promise<void>((resolve) => {
    confirm = resolve
  })
  const failed = vi.fn().mockReturnValueOnce(confirmation).mockRejectedValueOnce(new Error())
  listenForEvents(subscription, createEventConsumer({ append }, { retry, failed }))
  const deliver = () => subscription.emit('invalid_content', new Error(), {}, ack)
  deliver()
  expect(failed).toHaveBeenCalledWith('invalid-event', undefined)
  expect(ack).not.toHaveBeenCalled()
  confirm()
  await confirmation
  expect(ack.mock.calls).toEqual([[]])
  deliver()
  await Promise.resolve()
  expect(ack).toHaveBeenLastCalledWith(expect.any(Error), {
    strategy: 'nack',
    requeue: true,
    defer: 5000,
  })
  expect(append).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it('quarantines malformed Unicode and reserved producers without a storage retry', async () => {
  const failed = vi.fn(),
    retry = vi.fn(),
    append = vi.fn()
  const consume = createEventConsumer({ append }, { retry, failed })
  for (const patch of [{ message: '\ud800' }, { producer: 'legacy-http' }])
    await consume({ ...event, ...patch }, 0, vi.fn())
  expect(failed.mock.calls).toEqual([
    ['invalid-event', undefined],
    ['invalid-event', undefined],
  ])
  expect(append).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})
