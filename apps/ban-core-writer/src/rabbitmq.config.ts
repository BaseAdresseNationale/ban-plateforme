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
import { publications } from './publications.js'

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('writer')
const administrativeQueue = rabbitQueues.service('writer-administrative-context')

export { publications } from './publications.js'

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
      publications: {
        [publications.lookupAccepted]: {
          exchange: exchangeName,
          routingKey: routingKeys.balLookupAccepted,
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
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
        [administrativeQueue]: { assert: true, options: queueOptions },
        [`${administrativeQueue}.retry`]: {
          assert: true,
          options: {
            ...queueOptions,
            messageTtl: 30_000,
            deadLetterExchange: '',
            deadLetterRoutingKey: administrativeQueue,
            arguments: {
              'x-queue-type': 'quorum',
              'x-dead-letter-strategy': 'at-least-once',
              'x-overflow': 'reject-publish',
            },
          },
        },
        [`${administrativeQueue}.dead-letter`]: { assert: true, options: queueOptions },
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
