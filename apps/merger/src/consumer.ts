import type { Recovery } from 'rascal'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'
import { InvalidEnrichment } from '@ban/shared-lib'

import { publications } from './rabbitmq.config.js'

export const createMergerConsumer =
  (
    accept: (content: unknown, service: string) => Promise<unknown>,
    broker: ConfirmedPublishBroker,
  ) =>
  async (
    content: unknown,
    service: string,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let failure: unknown
    try {
      await accept(content, service)
    } catch (error) {
      failure = error
    }
    if (failure === undefined) {
      await ack()
      return
    }
    const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    try {
      if (!(failure instanceof InvalidEnrichment) && count < 3)
        await publishConfirmed(
          broker,
          publications.retry,
          { service, original: content },
          { 'merger-attempts': count + 1 },
        )
      else
        await publishConfirmed(broker, publications.failed, {
          reason:
            failure instanceof InvalidEnrichment
              ? 'invalid-enrichment'
              : 'enrichment-retry-exhausted',
          service,
          original: content,
        })
    } catch {
      await ack(new Error('BAL enrichment join requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
