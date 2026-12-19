import {
  type RabbitMqBrokerConfig,
  balEnrichers,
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
const enrichmentQueues = balEnrichers.map(rabbitQueues.service)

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
      // Mandatory routing requires only one destination. Declare every destination before consumption.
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
            `${exchangeName}[${routingKeys.balParsed}] -> ${name}`,
            { source: exchangeName, destination: name, bindingKey: routingKeys.balParsed },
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
          routingKey: routingKeys.balParsed,
          confirm: true,
          options: { ...publishOptions, mandatory: true },
        },
      },
    },
  },
} satisfies RabbitMqBrokerConfig
