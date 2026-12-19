import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import { createGazetteer } from '@ban-team/gazetteer'
import rascal from 'rascal'

import { type BalMessage, type BalRow, publishConfirmed, retryPolicy } from '@ban/rabbitmq'

import { getCoordinates } from './coordinates.js'
import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const lookupConcurrency = 16

const gazetteerOptions = {
  dbPath: './data/gazetteer.sqlite',
  cacheEnabled: true,
  cacheSize: 100,
}

export async function startOldDistrict() {
  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
  const gazetteer = await createGazetteer(gazetteerOptions)
  const subscription = await broker.subscribe(subscriptions.balToOldDistrict)

  subscription.on('message', async (_message, content: BalMessage, ackOrNack) => {
    let phase: 'lookup' | 'publication' = 'lookup'
    try {
      const rows: BalRow[] = []
      for (let offset = 0; offset < content.rows.length; offset += lookupConcurrency) {
        // Attendre toutes les recherches en vol avant de transférer une entrée en erreur.
        const batch = await Promise.allSettled(
          content.rows.slice(offset, offset + lookupConcurrency).map(async (row) => {
            const coordinates = getCoordinates(row)
            const found = coordinates ? await gazetteer.find(coordinates) : null
            return {
              ...row,
              ban_enrich_old_district_name: found?.communeAncienne?.nom || undefined,
              ban_enrich_old_district_code: found?.communeAncienne?.code || undefined,
            }
          }),
        )
        for (const result of batch) {
          if (result.status === 'rejected') throw result.reason
          rows.push(result.value)
        }
        // Même si toutes les recherches sont en cache, laisser les E/S RabbitMQ progresser.
        await setImmediate()
      }

      phase = 'publication'
      await publishConfirmed(broker, publications.withOldDistrict, { ...content, rows })
    } catch {
      try {
        await publishConfirmed(broker, publications.deadLetter, content, {
          'old-district-failure': phase,
        })
        console.error(`[old-district] Échec ${phase} transféré en file d’échec`)
      } catch {
        console.error('[old-district] Transfert en file d’échec indisponible')
        ackOrNack(new Error('Old-district failure transfer unavailable'), {
          strategy: 'nack',
          requeue: true,
          defer: retryPolicy.delayMs,
        })
        return
      }
    }

    ackOrNack()
  })

  console.log('[old-district] En écoute...')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startOldDistrict()
  } catch {
    console.error('[old-district] Démarrage impossible')
    process.exit(1)
  }
}
