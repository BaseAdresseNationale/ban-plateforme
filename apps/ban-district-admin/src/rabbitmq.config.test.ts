import { describe, expect, it } from 'vitest'

import { routingKeys } from '@ban/rabbitmq/pipeline'

import { createAdministrativeRabbitConfig, publications } from './rabbitmq.config.js'

describe('administrative RabbitMQ topology', () => {
  it('binds enrichment input, confirmed outputs and a retry returning to its actual input queue', () => {
    const config = createAdministrativeRabbitConfig(
      { hostname: '127.0.0.1' },
      '/synthetic',
      'synthetic-admin',
      50,
    )
    const vhost = config.vhosts?.['/synthetic']
    expect(vhost?.bindings).toMatchObject({
      administrativeInput: { bindingKey: routingKeys.balParsed },
    })
    expect(vhost?.queues?.['synthetic-admin.retry']).toMatchObject({
      options: {
        messageTtl: 50,
        arguments: {
          'x-queue-type': 'quorum',
          'x-dead-letter-strategy': 'at-least-once',
          'x-overflow': 'reject-publish',
        },
        deadLetterExchange: '',
        deadLetterRoutingKey: 'synthetic-admin',
      },
    })
    expect(vhost?.publications?.[publications.updated]).toMatchObject({
      confirm: true,
      options: { mandatory: true, persistent: true },
      routingKey: routingKeys.administrativeContextUpdated,
    })
    expect(() => createAdministrativeRabbitConfig({}, '/', 'synthetic', 0)).toThrow()
  })
})
