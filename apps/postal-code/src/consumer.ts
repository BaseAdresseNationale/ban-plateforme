import type { Recovery } from 'rascal'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { InvalidPostalMessage } from './enrichment.js'
import { publications } from './rabbitmq.config.js'

export const createPostalConsumer =
  (
    enrich: (content: unknown) => Promise<unknown>,
    broker: PublishBroker,
    report: (event: string) => void = () => {},
  ) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let failure: unknown
    let succeeded = false
    try {
      if (Buffer.isBuffer(content)) throw new InvalidPostalMessage()
      await publishConfirmed(broker, publications.enriched, await enrich(content))
      succeeded = true
    } catch (error) {
      failure = error
    }
    if (succeeded) {
      await ack()
      return
    }
    const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    const fatal = failure instanceof InvalidPostalMessage
    try {
      if (!fatal && count < 3) {
        await publishConfirmed(broker, publications.retry, content, {
          'postal-code-attempts': count + 1,
        })
        report('retry-confirmed')
      } else {
        const rejected = Buffer.isBuffer(content)
          ? { reason: 'invalid-content', originalBase64: content.toString('base64') }
          : { reason: fatal ? 'invalid-input' : 'retry-exhausted', original: content }
        await publishConfirmed(broker, publications.failed, rejected)
        report('quarantine-confirmed')
      }
    } catch {
      report('retry-publication-failed')
      await ack(new Error('Postal processing requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
