import { describe, expect, it } from 'vitest'

import { createPostalRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'

const connection = { hostname: '127.0.0.1', port: 1, user: 'fictive', password: 'fictive' }

describe('postal RabbitMQ topology', () => {
  it('uses an isolated queue, confirmed mandatory publications and a queue-specific retry return', () => {
    const config = createPostalRabbitConfig(connection, 'postal-test', 'synthetic.postal', 10)
    const vhost = config.vhosts['postal-test']
    expect(vhost.connection).toEqual(connection)
    expect(vhost.bindings.postalInput.bindingKey).toBe('bal.enriched.ban-district-admin')
    expect(vhost.bindings.postalInput.destination).toBe('synthetic.postal')
    expect(vhost.subscriptions[subscriptions.enrich].queue).toBe('synthetic.postal')
    expect(vhost.queues['synthetic.postal.retry'].options).toMatchObject({
      messageTtl: 10,
      deadLetterExchange: '',
      deadLetterRoutingKey: 'synthetic.postal',
      durable: true,
      arguments: {
        'x-queue-type': 'quorum',
        'x-dead-letter-strategy': 'at-least-once',
        'x-overflow': 'reject-publish',
      },
    })
    expect(vhost.publications[publications.enriched]).toMatchObject({
      routingKey: 'bal.enriched.postal-code',
    })
    expect(vhost.publications[publications.retry]).toMatchObject({
      queue: 'synthetic.postal.retry',
    })
    expect(vhost.publications[publications.failed]).toMatchObject({
      queue: 'synthetic.postal.dead-letter',
    })
    for (const publication of Object.values(vhost.publications)) {
      expect(publication).toMatchObject({
        confirm: true,
        options: { persistent: true, mandatory: true },
      })
    }
  })

  it.each([0, -1, 0.1, NaN])('rejects invalid retry delay %s', (delay) => {
    expect(() => createPostalRabbitConfig(connection, '/', 'synthetic', delay)).toThrow()
  })
})
