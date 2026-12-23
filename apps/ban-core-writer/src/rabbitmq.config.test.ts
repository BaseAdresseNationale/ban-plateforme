import { describe, expect, it } from 'vitest'

import { administrativePublications } from './administrative-context.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

describe('writer administrative context topology', () => {
  it('uses a distinct durable queue and wires retries back to that queue', () => {
    const vhost = rabbitmqConfig.vhosts['/']
    expect(vhost.subscriptions[subscriptions.administrativeContextUpdated].queue).toBe(
      'ban.writer-administrative-context',
    )
    expect(vhost.queues['ban.writer-administrative-context.retry'].options).toMatchObject({
      deadLetterRoutingKey: 'ban.writer-administrative-context',
      messageTtl: 30_000,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-strategy': 'at-least-once',
        'x-overflow': 'reject-publish',
      },
      deadLetterExchange: '',
    })
    expect(vhost.publications[administrativePublications.retry]).toMatchObject({
      confirm: true,
      options: { persistent: true, mandatory: true },
    })
  })
})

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
    expect(
      Object.values(vhost.bindings).filter((binding) => binding.destination === 'ban.writer'),
    ).toHaveLength(1)
  })
})
