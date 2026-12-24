import {
  type RabbitMqBrokerConfig,
  connectionConfig,
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq'

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('parser')
const administrativeQueue = rabbitQueues.service('ban-district-admin')

export const subscriptions = {
  balUploaded: 'balUploaded',
} as const

export const publications = {
  dispatchEnrichments: 'dispatchEnrichments',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
      },
      queues: {
        [queueName]: { assert: true, options: queueOptions },
        [administrativeQueue]: { assert: true, options: queueOptions },
      },
      bindings: {
        upload: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balUploaded,
        },
        parsed: {
          source: exchangeName,
          destination: administrativeQueue,
          bindingKey: routingKeys.balParsed,
        },
      },
      subscriptions: {
        [subscriptions.balUploaded]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
      publications: {
        [publications.dispatchEnrichments]: {
          exchange: exchangeName,
          routingKey: routingKeys.balParsed,
          confirm: true,
          options: { ...publishOptions, mandatory: true },
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
