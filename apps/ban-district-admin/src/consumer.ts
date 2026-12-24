import type { Recovery } from 'rascal'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import {
  AdministrativeContextUnavailable,
  AdministrativeInputError,
  enrichAdministrativeContext,
} from './enrichment.js'
import { publications } from './rabbitmq.config.js'
import type { DistrictRepository } from './repository.js'

export const createAdministrativeConsumer =
  (
    repository: Pick<DistrictRepository, 'read'>,
    broker: ConfirmedPublishBroker,
    report: (event: string) => void = () => {},
  ) =>
  async (
    content: unknown,
    attempts: unknown,
    ack: (error?: Error, recovery?: Recovery) => unknown,
  ): Promise<void> => {
    let failure: Error | undefined
    try {
      const enriched = await enrichAdministrativeContext(content, repository)
      // Une seule copie par commune sur le bus. Le merger la répartit après les quatre calculs.
      const sent = new Set<string>()
      for (const row of enriched.rows) {
        if (!row.ban_enrich_administrative_context || typeof row.id_ban_commune !== 'string')
          continue
        const id = row.id_ban_commune.toLowerCase()
        if (sent.has(id)) delete row.ban_enrich_administrative_context
        else sent.add(id)
      }
      await publishConfirmed(broker, publications.enriched, enriched)
    } catch (error) {
      failure = error instanceof Error ? error : new Error('Administrative enrichment failed')
    }
    if (!failure) {
      await ack()
      return
    }
    const count = Number.isSafeInteger(attempts) && Number(attempts) >= 0 ? Number(attempts) : 0
    const invalid = failure instanceof AdministrativeInputError
    const detail = failure instanceof AdministrativeContextUnavailable ? failure.detail : undefined
    try {
      if (!invalid && !detail && count < 3) {
        await publishConfirmed(broker, publications.retry, content, {
          'administrative-attempts': count + 1,
        })
        report('retry-confirmed')
      } else {
        await publishConfirmed(broker, publications.failed, {
          reason: invalid
            ? 'invalid-input'
            : detail
              ? 'context-missing-or-stale'
              : 'retry-exhausted',
          ...(detail && { detail }),
          original: content,
        })
        report('quarantine-confirmed')
      }
    } catch {
      report('recovery-publication-failed')
      await ack(new Error('Administrative enrichment requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
