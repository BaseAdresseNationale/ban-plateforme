import type { Recovery } from 'rascal'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { reportPublications } from './rabbitmq.js'

export const createReportWriteConsumer =
  (
    persist: (content: unknown) => Promise<void>,
    broker: PublishBroker,
    terminal: (content: unknown) => Promise<void> = async () => {},
  ) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    try {
      await persist(content)
    } catch {
      const count =
        typeof attempts === 'number' && Number.isSafeInteger(attempts) && attempts >= 0
          ? attempts
          : 0
      try {
        if (count >= 3) await terminal(content)
        await publishConfirmed(
          broker,
          count < 3 ? reportPublications.retry : reportPublications.failed,
          content,
          { 'x-report-writer-attempt': count + 1 },
        )
      } catch {
        await ack(new Error('Report persistence requires retry'), {
          strategy: 'nack',
          requeue: true,
          defer: 5_000,
        })
        return
      }
      await ack()
      return
    }
    // An ACK transport failure must not publish the already committed proposal again here.
    await ack()
  }
