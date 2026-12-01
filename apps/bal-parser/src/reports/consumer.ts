import type { Recovery } from 'rascal'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { ReportParseError, parseReportImport } from './parse.js'
import { reportPublications } from './rabbitmq.js'

export const handleReportImport = async (
  broker: PublishBroker,
  content: unknown,
  acknowledge: (error?: Error, recovery?: Recovery) => unknown,
  headers: Record<string, unknown> = {},
): Promise<void> => {
  let failure: unknown
  try {
    const parsed = parseReportImport(content)
    await publishConfirmed(broker, reportPublications.parsed, parsed)
  } catch (error) {
    failure = error
  }
  if (!failure) {
    await acknowledge()
    return
  }
  const previous = headers['x-report-parser-attempt']
  const attempt =
    typeof previous === 'number' && Number.isSafeInteger(previous) && previous >= 0 ? previous : 0
  const terminal = failure instanceof ReportParseError || attempt >= 3
  try {
    await publishConfirmed(
      broker,
      terminal ? reportPublications.failed : reportPublications.retry,
      content,
      { 'x-report-parser-attempt': attempt + 1 },
    )
  } catch {
    // The original must remain available when neither the result nor recovery was confirmed.
    await acknowledge(new Error('Report parser publication unavailable'), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
    return
  }
  await acknowledge()
}
