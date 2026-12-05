import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import { readRabbitEnvironment } from '@ban/config/connection'
import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'

import { createOrchestratorConsumer } from './consumer.js'
import { createOrchestratorRabbitConfig, subscriptions } from './rabbitmq.config.js'

export const startOrchestrator = async (
  runtime: {
    env?: Record<string, string | undefined>
    createBroker?: typeof rascal.BrokerAsPromised.create
  } = {},
) => {
  const { connection, vhost } = readRabbitEnvironment(runtime.env ?? process.env)
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(
      createOrchestratorRabbitConfig(connection, vhost),
    )
    broker.on('error', () => console.error('[orchestrator] Broker unavailable'))
    const consumer = createOrchestratorConsumer(broker),
      subscription = await broker.subscribe(subscriptions.balParsed)
    subscription.on('error', () => console.error('[orchestrator] Subscription unavailable'))
    subscription.on('message', (message, content, ack) => {
      void consumer(content, message.properties.headers?.['orchestrator-attempts'], ack).catch(() =>
        console.error('[orchestrator] Acknowledgement failed'),
      )
    })
    const active = broker
    return () => active.shutdown()
  } catch (error) {
    if (broker) await broker.shutdown()
    else await shutdownFailedBroker(error)
    throw new Error('Orchestrator startup failed')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startOrchestrator()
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
      console.error('[orchestrator] Startup failed')
      process.exitCode = 1
    })
}
