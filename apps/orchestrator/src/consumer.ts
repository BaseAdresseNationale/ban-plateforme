import type { Recovery } from 'rascal'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'
import { InvalidEnrichment } from '@ban/shared-lib'

import { prepareEnrichmentRequest } from './orchestrate.js'
import { publications } from './rabbitmq.config.js'

export const createOrchestratorConsumer =
  (broker: ConfirmedPublishBroker) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let failure: unknown
    try {
      await publishConfirmed(
        broker,
        publications.fanoutEnrichments,
        prepareEnrichmentRequest(content),
      )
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
        await publishConfirmed(broker, publications.retry, content, {
          'orchestrator-attempts': count + 1,
        })
      else
        await publishConfirmed(broker, publications.failed, {
          reason:
            failure instanceof InvalidEnrichment
              ? 'invalid-bal-input'
              : 'orchestrator-retry-exhausted',
          original: content,
        })
    } catch {
      await ack(new Error('BAL orchestration requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
