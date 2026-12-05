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
      deadLetterExchange: '',
    })
    expect(vhost.publications[administrativePublications.retry]).toMatchObject({
      confirm: true,
      options: { persistent: true, mandatory: true },
    })
  })
})
