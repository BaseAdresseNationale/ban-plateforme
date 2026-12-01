import type { Recovery } from 'rascal'

import { InvalidReportExportCommand, parseReportExportCommand } from './command.js'
import { reportPublications } from './rabbitmq.config.js'
import type { ReportExportCommand } from './types.js'

type Acknowledge = (error?: Error, recovery?: Recovery) => unknown
export interface ReportConsumerDependencies {
  execute(command: ReportExportCommand): Promise<unknown>
  publish(name: string, value: unknown, headers?: Record<string, unknown>): Promise<void>
}

export const createReportExportConsumer =
  ({ execute, publish }: ReportConsumerDependencies) =>
  async (content: unknown, attempts: unknown, ack: Acknowledge): Promise<void> => {
    let failure: unknown
    try {
      await execute(parseReportExportCommand(content))
    } catch (error) {
      failure = error
    }
    if (!failure) {
      await ack()
      return
    }
    const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    const fatal = failure instanceof InvalidReportExportCommand
    try {
      if (!fatal && count < 3) {
        await publish(reportPublications.retry, content, { 'report-export-attempts': count + 1 })
      } else {
        await publish(reportPublications.failed, {
          reason: fatal ? 'invalid-command' : 'retry-exhausted',
          original: content,
        })
      }
    } catch {
      await ack(new Error('Report export recovery requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
