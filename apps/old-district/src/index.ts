import type { BalMessage } from '@ban/rabbitmq'

import { getCoordinates } from './coordinates.js'
import { getGazetteerConfig, loadGazetteerEnvironment } from './gazetteer-config.js'
import { preparationError, validateGazetteer } from './gazetteer-data.js'

const serviceName = 'old-district'

async function main() {
  try {
    loadGazetteerEnvironment()
    const config = getGazetteerConfig()
    try {
      await validateGazetteer(config.dbPath, config.sha256)
    } catch (error) {
      throw preparationError(config.dbPath, (error as Error).message)
    }

    const { createGazetteer } = await import('@ban-team/gazetteer')
    const gazetteer = await createGazetteer({
      dbPath: config.dbPath,
      cacheEnabled: true,
      cacheSize: 100,
    })
    const { default: rascal } = await import('rascal')
    const { publications, rabbitmqConfig, subscriptions } = await import('./rabbitmq.config.js')
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    const subscription = await broker.subscribe(subscriptions.balToOldDistrict)

    subscription.on(
      'message',
      async (_message: unknown, content: BalMessage, ackOrNack: (error?: Error) => void) => {
        try {
          const oldDistricts = await Promise.all(
            content.rows.map(async (row) => {
              const coordinates = getCoordinates(row)
              if (!coordinates) return null
              const { communeAncienne } = (await gazetteer.find(coordinates)) || {}
              return {
                old_district_name: communeAncienne?.nom || undefined,
                old_district_code: communeAncienne?.code || undefined,
              }
            }),
          )

          const enriched = {
            ...content,
            rows: content.rows.map((row, index: number) => ({
              ...row,
              ban_enrich_old_district_name: oldDistricts[index]?.old_district_name,
              ban_enrich_old_district_code: oldDistricts[index]?.old_district_code,
            })),
          }

          await broker.publish(publications.withOldDistrict, JSON.stringify(enriched), {
            options: { contentType: 'application/json' },
          })
        } catch (error) {
          ackOrNack(error instanceof Error ? error : new Error('Old-district processing failed'))
          return
        }
        ackOrNack()
      },
    )

    console.log(`[${serviceName}] En écoute...`)
  } catch (err) {
    console.error(
      `[${serviceName}] Erreur :`,
      err instanceof Error ? err.message : 'Erreur inconnue.',
    )
    process.exit(1)
  }
}

await main()
