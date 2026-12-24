import {
  type RabbitMqBrokerConfig,
  connectionConfig,
  deadLetterQueueOptions,
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq'

const exchangeName = rabbitExchanges.pipeline
const queueName = rabbitQueues.service('old-district')
const deadLetterQueueName = rabbitQueues.deadLetter('old-district')

export const subscriptions = {
  balToOldDistrict: 'balToOldDistrict',
} as const

export const publications = {
  deadLetter: 'oldDistrictDeadLetter',
  withOldDistrict: 'withOldDistrict',
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [exchangeName]: exchangesConfig.pipeline,
      },
      queues: {
        [deadLetterQueueName]: {
          assert: true,
          options: deadLetterQueueOptions,
        },
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings: {
        [`${exchangeName}[${routingKeys.balEnrichedAdministrativeContext}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balEnrichedAdministrativeContext,
        },
      },
      subscriptions: {
        [subscriptions.balToOldDistrict]: {
          queue: queueName,
          ...subscriptionDefaults,
        },
      },
      publications: {
        [publications.deadLetter]: {
          queue: deadLetterQueueName,
          confirm: true,
          options: { ...publishOptions, mandatory: true },
        },
        [publications.withOldDistrict]: {
          exchange: exchangeName,
          routingKey: routingKeys.balEnrichedOldDistrict,
          confirm: true,
          options: { ...publishOptions, mandatory: true },
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
