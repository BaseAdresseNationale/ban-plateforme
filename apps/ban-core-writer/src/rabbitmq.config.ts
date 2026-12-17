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

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('writer')

export { publications } from './publications.js'

import { publications } from './publications.js'

export const subscriptions = {
  balReady: 'balReady',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
      },
      publications: {
        [publications.retry]: {
          queue: `${queueName}.retry.v1`,
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
        [publications.quarantine]: {
          queue: `${queueName}.quarantine.v1`,
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
      },
      queues: {
        [`${queueName}.retry.v1`]: {
          assert: true,
          options: {
            durable: true,
            messageTtl: 30_000,
            deadLetterExchange: '',
            deadLetterRoutingKey: queueName,
            arguments: {
              'x-queue-type': 'quorum',
              'x-dead-letter-strategy': 'at-least-once',
              'x-overflow': 'reject-publish',
            },
          },
        },
        [`${queueName}.quarantine.v1`]: { assert: true, options: queueOptions },
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings: {
        [`${exchangeName}[${routingKeys.balReady}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balReady,
        },
      },
      subscriptions: {
        [subscriptions.balReady]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
