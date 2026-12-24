import type { Recovery } from 'rascal'

import type { AdministrativeContextUpdate, ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'
import { parseAdministrativeContextUpdate, publishConfirmed } from '@ban/rabbitmq/pipeline'

export class AdministrativeCodeChanged extends Error {}

export const administrativePublications = {
  retry: 'writerAdministrativeRetry',
  failed: 'writerAdministrativeFailed',
} as const

export interface AdministrativeProjectionCollection {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { upsert: boolean },
  ): Promise<unknown>
  findOne(filter: Record<string, unknown>): Promise<unknown>
}

/** Projection source uniquement, distincte des documents lookup publiés par version. */
export async function storeAdministrativeContext(
  collection: AdministrativeProjectionCollection,
  incoming: AdministrativeContextUpdate,
): Promise<AdministrativeContextUpdate> {
  try {
    await collection.updateOne(
      { _id: incoming.districtId, revision: { $lt: incoming.revision } },
      {
        $set: {
          ...incoming,
          lookupRefresh: { dueAt: new Date(Date.now() + 300_000), attempts: 0 },
        },
      },
      { upsert: true },
    )
  } catch (error) {
    // Une révision identique/supérieure peut gagner l'upsert concurrent sur l'unique _id.
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 11000) {
      throw error
    }
  }
  const stored = parseAdministrativeContextUpdate(
    await collection.findOne({ _id: incoming.districtId }),
  )
  if (
    stored.districtId !== incoming.districtId ||
    stored.revision < incoming.revision ||
    (stored.revision === incoming.revision && stored.contentHash !== incoming.contentHash)
  ) {
    throw new Error('Administrative context revision conflict')
  }
  return stored
}

/** Le callback est rejoué même si le contexte a déjà été stocké avant une panne. */
export const createAdministrativeProjectionConsumer =
  (
    collection: AdministrativeProjectionCollection,
    broker: ConfirmedPublishBroker,
    onContextUpdated: (context: AdministrativeContextUpdate) => Promise<void> = async () => {},
    report: (event: string) => void = () => {},
  ) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let input: AdministrativeContextUpdate
    try {
      input = parseAdministrativeContextUpdate(content)
    } catch {
      try {
        await publishConfirmed(broker, administrativePublications.failed, {
          reason: 'invalid-context-update',
          original: content,
        })
      } catch {
        await ack(new Error('Administrative projection requires retry'), {
          strategy: 'nack',
          requeue: true,
          defer: 5_000,
        })
        return
      }
      await ack()
      return
    }
    try {
      const current = await storeAdministrativeContext(collection, input)
      await onContextUpdated(current)
    } catch (error) {
      const changed = error instanceof AdministrativeCodeChanged
      const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
      try {
        if (!changed && count < 3) {
          await publishConfirmed(broker, administrativePublications.retry, content, {
            'administrative-projection-attempts': count + 1,
          })
        } else {
          await publishConfirmed(broker, administrativePublications.failed, {
            reason: changed ? 'new-bal-required' : 'context-projection-retry-exhausted',
            original: content,
          })
        }
      } catch {
        report('administrative-recovery-publication-failed')
        await ack(new Error('Administrative projection requires retry'), {
          strategy: 'nack',
          requeue: true,
          defer: 5_000,
        })
        return
      }
      await ack()
      return
    }
    await ack()
  }
