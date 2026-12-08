import { EventEmitter } from 'node:events'

import { expect, it, vi } from 'vitest'

import { createMergerConsumer } from './consumer.js'
import { publications } from './rabbitmq.config.js'

const fixture = () => {
  const sessions: EventEmitter[] = []
  const broker = {
    config: {
      publications: Object.fromEntries(
        Object.values(publications).map((name) => [
          name,
          { confirm: true, options: { persistent: true, mandatory: true } },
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
it('does not acknowledge until its recovery publication is confirmed and retains unroutable originals', async () => {
  const { broker, sessions, ack } = fixture(),
    content = { id: 'synthetic-invalid-or-transient' }
  const task = createMergerConsumer(async () => {
    throw new Error('synthetic unavailable')
  }, broker)(content, 'beautifier', 0, ack)
  await until(() => sessions.length === 1)
  expect(ack).not.toHaveBeenCalled()
  sessions[0].emit('return')
  await task
  expect(ack).toHaveBeenCalledWith(expect.any(Error), {
    strategy: 'nack',
    requeue: true,
    defer: 5_000,
  })
  expect(ack).not.toHaveBeenCalledWith()
})
