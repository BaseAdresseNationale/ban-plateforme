import type { ConnectionConfig } from 'rascal'

import {
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

export const reportSubscriptions = {
  parsed: 'parsedChangeReports',
  parserFailed: 'failedReportParses',
} as const
export const reportPublications = {
  imports: 'requestedReportImport',
  exports: 'requestedReportExport',
  retry: 'retryReportWrite',
  failed: 'failedReportWrite',
  parserArchive: 'archiveReportParseFailure',
} as const
const queue = rabbitQueues.service('report-writer')
const retry = rabbitQueues.retry('report-writer')
const failed = rabbitQueues.deadLetter('report-writer')
const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }

export const createReportWriterConfig = (connection: ConnectionConfig) => ({
  vhosts: {
    '/': {
      connection,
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
        'ban.report-parser.dead-letter': { assert: true, options: queueOptions },
        'ban.report-parser.quarantine': { assert: true, options: queueOptions },
      },
      bindings: {
        reportWriter: {
          source: rabbitExchanges.commands,
          destination: queue,
          bindingKey: routingKeys.reportParsed,
        },
      },
      subscriptions: {
        [reportSubscriptions.parsed]: { queue, ...subscriptionDefaults },
        [reportSubscriptions.parserFailed]: {
          queue: 'ban.report-parser.dead-letter',
          ...subscriptionDefaults,
        },
      },
      publications: {
        [reportPublications.imports]: {
          ...confirmed,
          exchange: rabbitExchanges.commands,
          routingKey: routingKeys.reportImportRequested,
        },
        [reportPublications.exports]: {
          ...confirmed,
          exchange: rabbitExchanges.commands,
          routingKey: routingKeys.reportExportRequested,
        },
        [reportPublications.retry]: { ...confirmed, queue: retry },
        [reportPublications.failed]: { ...confirmed, queue: failed },
        [reportPublications.parserArchive]: { ...confirmed, queue: 'ban.report-parser.quarantine' },
      },
    },
  },
})
