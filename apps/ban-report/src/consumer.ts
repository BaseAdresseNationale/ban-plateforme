import type { ReportEvent } from './event.js'
import { EventConflict, InvalidEvent, parseEvent } from './event.js'
import type { EventWriter } from './repository.js'

export interface ReportRecovery {
  retry(value: unknown, attempt: number): Promise<void>
  failed(reason: string, event?: ReportEvent): Promise<void>
}
export const createEventConsumer =
  (writer: EventWriter, recovery: ReportRecovery) =>
  async (content: unknown, attempts: unknown, acknowledge: (error?: Error) => void) => {
    let failure: unknown
    let event: ReportEvent | undefined
    try {
      event = parseEvent(content)
      await writer.append(event)
    } catch (error) {
      failure = error
    }
    if (!failure) {
      acknowledge()
      return
    }
    const attempt = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    try {
      if (failure instanceof InvalidEvent || failure instanceof EventConflict) {
        await recovery.failed(
          failure instanceof EventConflict ? 'identity-conflict' : 'invalid-event',
          event,
        )
      } else if (attempt < 3) await recovery.retry(content, attempt + 1)
      else await recovery.failed('storage-retry-exhausted', event)
    } catch {
      acknowledge(new Error('Recovery publication failed'))
      return
    }
    acknowledge()
  }
