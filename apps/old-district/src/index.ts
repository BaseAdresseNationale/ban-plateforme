import { createGazetteer } from '@ban-team/gazetteer'
import rascal from 'rascal'

import type { BalMessage } from '@ban/rabbitmq'

import { getCoordinates } from './coordinates.js'
import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const serviceName = 'old-district'

const gazetteerOptions = {
  dbPath: './data/gazetteer.sqlite',
  cacheEnabled: true,
  cacheSize: 100,
}

async function main() {
  try {
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)

    const gazetteer = await createGazetteer(gazetteerOptions)
    const subscription = await broker.subscribe(subscriptions.balToOldDistrict)

    subscription.on(
      'message',
      async (_message, content: BalMessage, ackOrNack: (error?: Error) => void) => {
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
    console.error(`[${serviceName}] Erreur:`, err)
    process.exit(1)
  }
}

await main()
