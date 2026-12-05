import { expect, it } from 'vitest'

import { createMergerRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'

it('routes all enricher replies to the join and confirms ready publication', () => {
  const config = createMergerRabbitConfig({ hostname: '127.0.0.1', port: 1 }, 'fictive')
  const vhost = config.vhosts.fictive
  expect(vhost.bindings.enrichedInput.bindingKey).toBe('bal.enriched.*')
  expect(vhost.subscriptions[subscriptions.balEnriched].queue).toBe('ban.merger')
  expect(vhost.publications[publications.ready]).toMatchObject({
    routingKey: 'bal.ready',
    confirm: true,
    options: { persistent: true, mandatory: true },
  })
})
