import type { ConnectionConfig, RabbitMqBrokerConfig } from '@ban/rabbitmq/pipeline'
import {
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

export const subscriptions = { balParsed: 'balParsed' } as const
export const publications = {
  fanoutEnrichments: 'fanout.enrichments',
  retry: 'orchestratorRetry',
  failed: 'orchestratorFailed',
} as const
export const createOrchestratorRabbitConfig = (
  connection: ConnectionConfig,
  vhost = '/',
  queue = rabbitQueues.service('orchestrator'),
  delay = 30_000,
): RabbitMqBrokerConfig => {
  const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: { [rabbitExchanges.pipeline]: exchangesConfig.pipeline },
        queues: {
          [queue]: { assert: true, options: queueOptions },
          [`${queue}.retry`]: {
            assert: true,
            options: {
              ...queueOptions,
              messageTtl: delay,
              deadLetterExchange: '',
              deadLetterRoutingKey: queue,
            },
          },
          [`${queue}.dead-letter`]: { assert: true, options: queueOptions },
        },
        bindings: {
          parsedInput: {
            source: rabbitExchanges.pipeline,
            destination: queue,
            bindingKey: routingKeys.balParsed,
          },
        },
        subscriptions: { [subscriptions.balParsed]: { queue, ...subscriptionDefaults } },
        publications: {
          [publications.fanoutEnrichments]: {
            ...confirmed,
            exchange: rabbitExchanges.pipeline,
            routingKey: routingKeys.balEnrich,
          },
          [publications.retry]: { ...confirmed, queue: `${queue}.retry` },
          [publications.failed]: { ...confirmed, queue: `${queue}.dead-letter` },
        },
      },
    },
  }
}
