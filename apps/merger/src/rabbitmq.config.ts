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
export const publications = { ready: 'ready' } as const

export const createMergerRabbitConfig = (connection: ConnectionConfig, vhost = '/') => {
  const exchangeName = rabbitExchanges.pipeline
  const queueName = rabbitQueues.service('merger')
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: { [exchangeName]: exchangesConfig.pipeline },
        queues: { [queueName]: { assert: true, options: queueOptions } },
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
