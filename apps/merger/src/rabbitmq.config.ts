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
const queueName = rabbitQueues.service('merger')

export const subscriptions = {
  balEnriched: 'balEnriched',
} as const

export const publications = {
  ready: 'ready',
  quarantine: 'quarantine',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
      },
      queues: {
        [`${queueName}.quarantine.v1`]: { assert: true, options: queueOptions },
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings: {
        [`${exchangeName}[${routingKeys.balEnrichedAll}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balEnrichedAll,
        },
      },
      subscriptions: {
        [subscriptions.balEnriched]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
      publications: {
        [publications.quarantine]: {
          queue: `${queueName}.quarantine.v1`,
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
