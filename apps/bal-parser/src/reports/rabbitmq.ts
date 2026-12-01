import {
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

const queue = rabbitQueues.service('report-parser')
const retry = rabbitQueues.retry('report-parser')
const failed = rabbitQueues.deadLetter('report-parser')
const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }

export const reportSubscriptions = { imports: 'reportImports' } as const
export const reportPublications = {
  parsed: 'reportsParsed',
  retry: 'reportParserRetry',
  failed: 'reportParserFailed',
} as const

export const reportTopology = {
  exchanges: { [rabbitExchanges.commands]: exchangesConfig.commands },
  queues: {
    [queue]: { assert: true, options: queueOptions },
    [retry]: {
      assert: true,
      options: {
        ...queueOptions,
        messageTtl: 30_000,
        deadLetterExchange: '',
        deadLetterRoutingKey: queue,
      },
    },
    [failed]: { assert: true, options: queueOptions },
  },
  bindings: {
    reportImports: {
      source: rabbitExchanges.commands,
      destination: queue,
      bindingKey: routingKeys.reportImportRequested,
    },
  },
  subscriptions: {
    [reportSubscriptions.imports]: { queue, ...subscriptionDefaults },
  },
  publications: {
    [reportPublications.parsed]: {
      ...confirmed,
      exchange: rabbitExchanges.commands,
      routingKey: routingKeys.reportParsed,
    },
    [reportPublications.retry]: { ...confirmed, queue: retry },
    [reportPublications.failed]: { ...confirmed, queue: failed },
  },
}
