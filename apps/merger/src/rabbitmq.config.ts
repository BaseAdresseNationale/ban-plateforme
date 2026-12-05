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

export const subscriptions = { balEnriched: 'balEnriched' } as const
export const publications = {
  ready: 'ready',
  retry: 'mergerRetry',
  failed: 'mergerFailed',
} as const

export const createMergerRabbitConfig = (
  connection: ConnectionConfig,
  vhost = '/',
  queueName = rabbitQueues.service('merger'),
  delay = 30_000,
) => {
  const exchangeName = rabbitExchanges.pipeline
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: { [exchangeName]: exchangesConfig.pipeline },
        queues: {
          [queueName]: { assert: true, options: queueOptions },
          [`${queueName}.retry`]: {
            assert: true,
            options: {
              ...queueOptions,
              messageTtl: delay,
              deadLetterExchange: '',
              deadLetterRoutingKey: queueName,
            },
          },
          [`${queueName}.dead-letter`]: { assert: true, options: queueOptions },
        },
        bindings: {
          enrichedInput: {
            source: exchangeName,
            destination: queueName,
            bindingKey: routingKeys.balEnrichedAll,
          },
        },
        subscriptions: {
          [subscriptions.balEnriched]: { queue: queueName, ...subscriptionDefaults },
        },
        publications: {
          [publications.retry]: {
            queue: `${queueName}.retry`,
            confirm: true,
            options: { ...publishOptions, mandatory: true },
          },
          [publications.failed]: {
            queue: `${queueName}.dead-letter`,
            confirm: true,
            options: { ...publishOptions, mandatory: true },
          },
          [publications.ready]: {
            exchange: exchangeName,
            routingKey: routingKeys.balReady,
            confirm: true,
            options: { ...publishOptions, mandatory: true },
          },
        },
      },
    },
  } satisfies RabbitMqBrokerConfig
}
