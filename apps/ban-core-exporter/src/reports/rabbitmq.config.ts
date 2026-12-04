import {
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

export const reportSubscriptions = { requested: 'reportExportRequested' } as const
export const reportPublications = {
  retry: 'reportExportRetry',
  failed: 'reportExportFailed',
} as const

const queue = rabbitQueues.service('report-exporter')
const retry = `${queue}.retry`
const failed = `${queue}.dead-letter`
const confirmed = { confirm: true, options: { persistent: true, mandatory: true } }

export const reportRabbitConfig = {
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
    reportExportInput: {
      source: rabbitExchanges.commands,
      destination: queue,
      bindingKey: routingKeys.reportExportRequested,
    },
  },
  subscriptions: {
    [reportSubscriptions.requested]: { queue, ...subscriptionDefaults },
  },
  publications: {
    [reportPublications.retry]: { ...confirmed, queue: retry },
    [reportPublications.failed]: { ...confirmed, queue: failed },
  },
}
