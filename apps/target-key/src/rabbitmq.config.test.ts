import assert from 'node:assert/strict'

import { describe, expect, it } from 'vitest'

import { createRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'

describe('target-key scoped topology', () => {
  it('preserves the input queue arguments and routes delayed retries only to that queue', () => {
    const config = createRabbitConfig({ hostname: '127.0.0.1', port: 1 }, 'synthetic-vhost')
    const vhost = config.vhosts['synthetic-vhost']
    assert.ok(vhost)
    const {
      queues,
      subscriptions: configuredSubscriptions,
      publications: configuredPublications,
    } = vhost
    assert.ok(queues)
    assert.ok(configuredSubscriptions)
    assert.ok(configuredPublications)
    expect(queues['ban.target-key'].options).toEqual({ durable: true })
    expect(configuredPublications[publications.retry].queue).toBe('ban.target-key.retry')
    expect(queues['ban.target-key.retry'].options).toEqual({
      durable: true,
      messageTtl: 30_000,
      deadLetterExchange: '',
      deadLetterRoutingKey: 'ban.target-key',
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-strategy': 'at-least-once',
        'x-overflow': 'reject-publish',
      },
    })
    expect(queues['ban.target-key.dead-letter'].options).toEqual({ durable: true })
    expect(configuredSubscriptions[subscriptions.balToTargetKey].prefetch).toBe(1)
    for (const name of Object.values(publications)) {
      expect(configuredPublications[name]).toMatchObject({
        confirm: true,
        options: { mandatory: true, persistent: true },
      })
    }
  })
})
