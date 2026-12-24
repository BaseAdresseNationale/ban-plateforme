import type { Recovery } from 'rascal'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { InvalidLookupInput } from './contracts.js'
import { InvalidEnrichment } from './enrichment-contract.js'
import { lookupPublications } from './rabbitmq.config.js'

export const createLookupConsumer =
  (
    publish: (content: unknown) => Promise<unknown>,
    broker: ConfirmedPublishBroker,
    report: (event: string) => void = () => {},
  ) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let failure: unknown
    try {
      let input = content
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input)
        } catch {
          throw new InvalidLookupInput()
        }
      }
      await publish(input)
    } catch (error) {
      failure = error
    }
    if (failure === undefined) {
      await ack()
      return
    }
    const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    const invalid = failure instanceof InvalidLookupInput || failure instanceof InvalidEnrichment
    try {
      if (!invalid && count < 3) {
        await publishConfirmed(broker, lookupPublications.retry, content, {
          'lookup-attempts': count + 1,
        })
        report('retry-confirmed')
      } else {
        await publishConfirmed(broker, lookupPublications.failed, {
          reason: invalid ? 'invalid-lookup-input' : 'lookup-retry-exhausted',
          original: content,
        })
        report('quarantine-confirmed')
      }
    } catch {
      report('recovery-publication-failed')
      await ack(new Error('Lookup publication requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
