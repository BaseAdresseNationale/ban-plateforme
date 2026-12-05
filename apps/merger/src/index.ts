import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { createEnrichmentMerger } from './merge.js'
import { createMergerRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'

export async function startMerger() {
  // Loading the legacy environment is limited to explicit runtime startup.
  const { connectionConfig } = await import('@ban/rabbitmq')
  const broker = await rascal.BrokerAsPromised.create(
    createMergerRabbitConfig(connectionConfig, process.env.RABBITMQ_VHOST || '/'),
  )
  broker.on('error', () => console.error('[merger] Broker unavailable'))
  const merger = createEnrichmentMerger((content) =>
    publishConfirmed(broker, publications.ready, content),
  )
  const subscription = await broker.subscribe(subscriptions.balEnriched)
  subscription.on('error', () => console.error('[merger] Subscription unavailable'))
  subscription.on('message', (message, content, ack) => {
    const service = message.fields.routingKey.split('.').pop() ?? ''
    void merger
      .accept(content, service)
      .then(
        () => ack(),
        () =>
          ack(new Error('BAL enrichment join requires retry'), {
            strategy: 'nack',
            requeue: true,
            defer: 5_000,
          }),
      )
      .catch(() => console.error('[merger] Acknowledgement failed'))
  })
  return () => broker.shutdown()
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startMerger()
    .then((stop) => {
      const shutdown = () => {
        void stop().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('[merger] Startup failed')
      process.exitCode = 1
    })
}
