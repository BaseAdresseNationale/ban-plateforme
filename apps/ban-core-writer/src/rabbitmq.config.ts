import {
  type RabbitMqBrokerConfig,
  connectionConfig,
  exchangesConfig,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq'

import { administrativePublications } from './administrative-context.js'

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('writer')
const administrativeQueue = rabbitQueues.service('writer-administrative-context')

export const subscriptions = {
  balReady: 'balReady',
  administrativeContextUpdated: 'administrativeContextUpdated',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
      },
      queues: {
        [administrativeQueue]: { assert: true, options: queueOptions },
        [`${administrativeQueue}.retry`]: {
          assert: true,
          options: {
            ...queueOptions,
            messageTtl: 30_000,
            deadLetterExchange: '',
            deadLetterRoutingKey: administrativeQueue,
          },
        },
        [`${administrativeQueue}.dead-letter`]: { assert: true, options: queueOptions },
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings: {
        administrativeContext: {
          source: exchangeName,
          destination: administrativeQueue,
          bindingKey: routingKeys.administrativeContextUpdated,
        },
        [`${exchangeName}[${routingKeys.balReady}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balReady,
        },
      },
      publications: {
        [administrativePublications.retry]: {
          queue: `${administrativeQueue}.retry`,
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
        [administrativePublications.failed]: {
          queue: `${administrativeQueue}.dead-letter`,
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
      },
      subscriptions: {
        [subscriptions.administrativeContextUpdated]: {
          queue: administrativeQueue,
          ...subscriptionDefaults,
        },
        [subscriptions.balReady]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
