import { expect, it, vi } from 'vitest'

import { createCanonicalConsumer } from './canonical-consumer.js'

it('never ACKs a failed canonical PostgreSQL or Mongo persistence as success', async () => {
  for (const backend of ['PostgreSQL', 'Mongo']) {
    const ack = vi.fn(),
      report = vi.fn()
    await createCanonicalConsumer(async () => {
      throw new Error(`synthetic ${backend} failure`)
    }, report)({}, ack)
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
    expect(ack).not.toHaveBeenCalledWith()
    expect(report).toHaveBeenCalledOnce()
  }
})
it('ACKs only after the existing canonical persistence resolves', async () => {
  const ack = vi.fn()
  let release = () => {}
  const task = createCanonicalConsumer(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
  )({}, ack)
  expect(ack).not.toHaveBeenCalled()
  release()
  await task
  expect(ack).toHaveBeenCalledExactlyOnceWith()
})
