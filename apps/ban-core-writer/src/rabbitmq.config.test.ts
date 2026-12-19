import { describe, expect, it } from 'vitest'

import { rabbitmqConfig } from './rabbitmq.config.js'

describe('writer-only delayed topology', () => {
  it('preserves the input queue and uses a separate confirmed quorum TTL return', () => {
    const vhost = rabbitmqConfig.vhosts['/']
    expect(vhost.queues['ban.writer'].options).toEqual({ durable: true })
    expect(vhost.queues['ban.writer.retry.v1'].options).toEqual({
      durable: true,
      messageTtl: 30_000,
      deadLetterExchange: '',
      deadLetterRoutingKey: 'ban.writer',
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-strategy': 'at-least-once',
        'x-overflow': 'reject-publish',
      },
    })
    expect(
      Object.values(vhost.publications).every(
        (p) => p.confirm && p.options.mandatory && p.options.persistent,
      ),
    ).toBe(true)
    expect(Object.values(vhost.bindings)).toHaveLength(1)
  })
})
