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
  report: 'report',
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

export function reportExchange(env: NodeJS.ProcessEnv) {
  const enabled = env.BAN_REPORT_ENABLED ?? '0'
  if (enabled === '0') return
  if (enabled !== '1') throw new Error('BAN_REPORT_ENABLED doit valoir 0 ou 1')
  const exchange = env.BAN_REPORT_EXCHANGE ?? `${env.BAN_REPORT_NAMESPACE ?? 'ban.report'}.events`
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(exchange)) throw new Error('Invalid report exchange')
  return exchange
}

export function withReports(exchange: string): RabbitMqBrokerConfig {
  const host = rabbitmqConfig.vhosts['/']
  return {
    vhosts: {
      '/': {
        ...host,
        exchanges: {
          ...host.exchanges,
          [exchange]: { type: 'topic', assert: true, options: { durable: true } },
        },
        publications: {
          ...host.publications,
          [publications.report]: {
            exchange,
            routingKey: 'report.event.v1',
            confirm: true,
            options: { ...publishOptions, mandatory: true },
          },
        },
      },
    },
  }
}
