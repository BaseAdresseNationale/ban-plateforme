import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import type { BalMessage, BalRow } from '@ban/rabbitmq'

import { getCoordinates } from './coordinates.js'
import { getGazetteerConfig, loadGazetteerEnvironment } from './gazetteer-config.js'
import { prepareGazetteer } from './gazetteer-setup.js'

const lookupConcurrency = 16

export async function startOldDistrict() {
  const config = await prepareGazetteerOnStartup()
  const { createGazetteer } = await import('@ban-team/gazetteer')
  const gazetteer = await createGazetteer({
    dbPath: config.dbPath,
    cacheEnabled: true,
    cacheSize: 100,
  })
  const { default: rascal } = await import('rascal')
  const { publishConfirmed, retryPolicy } = await import('@ban/rabbitmq')
  const { publications, rabbitmqConfig, subscriptions } = await import('./rabbitmq.config.js')
  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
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

async function prepareGazetteerOnStartup() {
  try {
    loadGazetteerEnvironment()
    const config = getGazetteerConfig()
    await prepareGazetteer(config)
    return config
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Préparation du Gazetteer impossible')
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startOldDistrict()
  } catch {
    console.error('[old-district] Démarrage impossible')
    process.exit(1)
  }
}
