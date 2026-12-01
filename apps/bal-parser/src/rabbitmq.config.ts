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
  type RabbitMqBrokerConfig,
} from '@ban/rabbitmq'

import { reportTopology } from './reports/rabbitmq.js'

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('parser')

export const subscriptions = {
  balUploaded: 'balUploaded',
} as const

export const publications = {
  balParsed: 'balParsed',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
        ...reportTopology.exchanges,
      },
      queues: {
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
        ...reportTopology.queues,
      },
      bindings: {
        ...reportTopology.bindings,
        [`${exchangeName}[${routingKeys.balUploaded}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balUploaded,
        },
      },
      subscriptions: {
        ...reportTopology.subscriptions,
        [subscriptions.balUploaded]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
      publications: {
        ...reportTopology.publications,
        [publications.balParsed]: {
          exchange: exchangeName,
          routingKey: routingKeys.balParsed,
          options: publishOptions,
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
