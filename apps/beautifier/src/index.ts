import rascal from 'rascal'

import type { BalMessage } from '@ban/rabbitmq'
import { normalizeSuffixe, DEFAULT_ISO_CODE } from './string.js'

import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

import { getLabelsFromRow } from './labels.js'

async function main() {
  try {
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)

    const subscription = await broker.subscribe(subscriptions.balToBeautify)
    subscription.on('message', async (_message, content: BalMessage, ackOrNack: () => void) => {
      const defaultIsoCode = DEFAULT_ISO_CODE // TODO: replace by district default ISO code if available

      const enriched = {
        ...content,
        rows: content.rows.map((row) => ({
          ...row,
          ban_enrich_beautified_suffixe: row.suffixe ? normalizeSuffixe(row.suffixe) : '',
          ban_enrich_beautified_labels_voie_nom: getLabelsFromRow(row, 'voie_nom', defaultIsoCode),
          ban_enrich_beautified_labels_lieudit_complement_nom: getLabelsFromRow(
            row,
            'lieudit_complement_nom',
            defaultIsoCode,
          ),
          ban_enrich_beautified_labels_commune_nom: getLabelsFromRow(
            row,
            'commune_nom',
            defaultIsoCode,
          ),
        })),
      }

      await broker.publish(publications.beautified, JSON.stringify(enriched), {
        options: { contentType: 'application/json' },
      })

      console.log('[beautifier] Message publié sur "bal.enriched.beautifier"')
      ackOrNack()
    })

    console.log('[beautifier] En écoute...')
  } catch (err) {
    console.error('[beautifier] Erreur:', err)
    process.exit(1)
  }
}

await main()
