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
const enrichmentQueues = ['beautifier', 'target-key', 'old-district'].map(rabbitQueues.service)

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
      // Mandatory routing requires only one destination. Declare all three before consuming a BAL.
      queues: Object.fromEntries(
        [queueName, ...enrichmentQueues].map((name) => [
          name,
          { assert: true, options: queueOptions },
        ]),
      ),
      bindings: {
        [`${exchangeName}[${routingKeys.balUploaded}] -> ${queueName}`]: {
          source: exchangeName,
          destination: queueName,
          bindingKey: routingKeys.balUploaded,
        },
        ...Object.fromEntries(
          enrichmentQueues.map((name) => [
            `${exchangeName}[${routingKeys.balEnrich}] -> ${name}`,
            { source: exchangeName, destination: name, bindingKey: routingKeys.balEnrich },
          ]),
        ),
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
          routingKey: routingKeys.balEnrich,
          confirm: true,
          options: { ...publishOptions, mandatory: true },
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
