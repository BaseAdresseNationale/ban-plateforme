import { setTimeout as pause } from 'node:timers/promises'

import { type PublishBroker, publishConfirmed, retryPolicy } from '@ban/rabbitmq'
import { fitsBalMessage } from '@ban/rabbitmq/pipeline'

import {
  type Contribution,
  type Enricher,
  InvalidContribution,
  enricherFromRoutingKey,
  fuseContributions,
  parseContribution,
} from './contribution.js'
import { publications } from './rabbitmq.config.js'

class OversizedFusion extends InvalidContribution {}

type Received =
  { status: 'pending'; missing: Enricher[] } | { status: 'ready' } | { status: 'published' }

export interface MergerStore {
  receive(enricher: Enricher, contribution: Contribution): Promise<Received>
  finalize(
    id: string,
    publish: (
      contributions: Record<Enricher, Contribution>,
      renew: () => Promise<void>,
    ) => Promise<void>,
  ): Promise<void>
}

type Acknowledge = (error?: Error, recovery?: { strategy: 'nack'; requeue: true }) => void

const diagnosticCodes = new Set([
  'EACCES',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EIO',
  'ENOTFOUND',
  'ENOSPC',
  'EPIPE',
  'ETIMEDOUT',
])

function diagnosticCode(error: unknown) {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    diagnosticCodes.has(error.code)
  ) {
    return error.code
  }
  return 'UNKNOWN'
}

export function createMerger(
  store: MergerStore,
  broker: PublishBroker,
  wait: (ms: number) => Promise<unknown> = pause,
) {
  return async (routingKey: string, content: unknown, acknowledge: Acknowledge) => {
    try {
      try {
        const enricher = enricherFromRoutingKey(routingKey)
        const contribution = parseContribution(content)
        const result = await store.receive(enricher, contribution)
        if (result.status === 'ready') {
          await store.finalize(contribution.id, async (contributions, renew) => {
            const message = fuseContributions(contributions)
            if (!fitsBalMessage(message)) throw new OversizedFusion()
            await renew()
            await publishConfirmed(broker, publications.ready, message)
            console.log('[merger] Fusion complète confirmée')
          })
        } else if (result.status === 'pending') {
          console.log('[merger] Contributions en attente', result.missing)
        }
      } catch (error) {
        if (!(error instanceof InvalidContribution)) throw error
        const oversized = error instanceof OversizedFusion
        await publishConfirmed(
          broker,
          publications.quarantine,
          content,
          oversized ? { 'merger-failure': 'ready-too-large' } : {},
        )
        console.warn(
          oversized
            ? '[merger] bal.ready trop volumineux'
            : '[merger] Contribution invalide ou incompatible isolée',
        )
      }
    } catch (error) {
      console.error('[merger] Échec du traitement ou du transfert', { code: diagnosticCode(error) })
      await wait(retryPolicy.delayMs)
      acknowledge(new Error('Merger processing failed'), { strategy: 'nack', requeue: true })
      return
    }
    acknowledge()
  }
}
