import type { Pool } from 'pg'
import type { ConnectionConfig } from 'rascal'
import rascal from 'rascal'

import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { createReportWriteConsumer } from './consumer.js'
import { persistReportBatch } from './persist.js'
import type { ReportProjectionCollection } from './projection.js'
import { projectReports } from './projection.js'
import { createReportWriterConfig, reportPublications, reportSubscriptions } from './rabbitmq.js'
import { reevaluateReports } from './reevaluate.js'
import { relayReportJobs } from './relay.js'
import { failReportImport } from './terminal.js'

export const startReportService = async (
  pool: Pool,
  connection: ConnectionConfig,
  options: {
    collection?: ReportProjectionCollection
    onError?: (stage: string) => void
    intervalMs?: number
  } = {},
) => {
  const broker = await rascal.BrokerAsPromised.create(createReportWriterConfig(connection))
  const consumer = createReportWriteConsumer(
    (content) => persistReportBatch(pool, content),
    broker,
    (content) => failReportImport(pool, content),
  )
  const subscription = await broker.subscribe(reportSubscriptions.parsed)
  subscription.on('message', async (message, content, ack) => {
    try {
      await consumer(content, message.properties.headers?.['x-report-writer-attempt'], ack)
    } catch {
      options.onError?.('acknowledgement')
    }
  })
  const parserFailures = await broker.subscribe(reportSubscriptions.parserFailed)
  parserFailures.on('message', async (_message, content, ack) => {
    try {
      await failReportImport(pool, content)
      await publishConfirmed(broker, reportPublications.parserArchive, content)
    } catch {
      ack(new Error('Report failure requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    ack()
  })
  let stopped = false
  let active: Promise<void> | null = null
  const tick = () => {
    if (stopped || active !== null) return
    active = (async () => {
      for (const [stage, run] of [
        ['relay', () => relayReportJobs(pool, broker)],
        ['reevaluate', () => reevaluateReports(pool)],
        [
          'projection',
          () =>
            options.collection ? projectReports(pool, options.collection) : Promise.resolve(0),
        ],
      ] as const) {
        try {
          await run()
        } catch {
          options.onError?.(stage)
        }
      }
    })().finally(() => {
      active = null
    })
  }
  const timer = setInterval(tick, options.intervalMs ?? 2_000)
  tick()
  return {
    async stop() {
      stopped = true
      clearInterval(timer)
      await active
      await broker.shutdown()
    },
  }
}
