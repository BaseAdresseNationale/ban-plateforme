import type { AckOrNack, SubscriberSessionAsPromised } from 'rascal'

import type { ReportEvent } from './event.js'
import { EventConflict, InvalidEvent, parseIncomingEvent } from './event.js'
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
      event = parseIncomingEvent(content)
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

export function listenForEvents(
  subscription: Pick<SubscriberSessionAsPromised, 'on'>,
  consume: ReturnType<typeof createEventConsumer>,
) {
  const receive = (content: unknown, attempts: unknown, ack: AckOrNack) =>
    consume(content, attempts, (error) =>
      error ? ack(error, { strategy: 'nack', requeue: true, defer: 5_000 }) : ack(),
    ).catch(() => console.error('ban-report: acknowledgement failed'))
  subscription.on('invalid_content', (_error, _message, ack) => receive(undefined, undefined, ack))
  subscription.on('message', (message, content, ack) =>
    receive(content, message.properties.headers?.['report-attempts'], ack),
  )
}
