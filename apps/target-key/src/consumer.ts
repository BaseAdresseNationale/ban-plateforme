import type { Recovery } from 'rascal'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import type { PreparedMessage } from './keys.js'
import { InvalidTargetKeyInput, decodeInput, enrichMessage, prepareMessage } from './keys.js'
import { publications } from './rabbitmq.config.js'
import { RegistryUnavailable } from './registry.js'

export interface Registry {
  resolve<T>(input: PreparedMessage, select: (codes: Record<string, string>) => T): Promise<T>
}

export const createConsumer =
  (registry: Registry, broker: PublishBroker, report: (event: string) => void = () => {}) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let original = content
    let failure: unknown
    let succeeded = false
    try {
      if (Buffer.isBuffer(content)) original = decodeInput(content)
      const input = prepareMessage(original)
      const result = await registry.resolve(input, (codes) => enrichMessage(input, codes))
      await publishConfirmed(broker, publications.withTargetKey, result)
      succeeded = true
    } catch (error) {
      failure = error
    }
    if (succeeded) {
      await ack()
      return
    }
    const count = Number.isInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    const fatal = failure instanceof InvalidTargetKeyInput || failure instanceof RegistryUnavailable
    try {
      if (!fatal && count < 3) {
        await publishConfirmed(broker, publications.retry, original, {
          'target-key-attempts': count + 1,
        })
        report('retry-confirmed')
      } else {
        if (failure instanceof InvalidTargetKeyInput && failure.limit) {
          report(`limit-${failure.limit}`)
        }
        await publishConfirmed(broker, publications.failed, {
          reason: fatal ? 'invalid-or-unavailable-input' : 'retry-exhausted',
          original: Buffer.isBuffer(original) ? original.toString() : original,
        })
        report('quarantine-confirmed')
      }
    } catch {
      report('retry-publication-failed')
      await ack(new Error('Target-key processing requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
