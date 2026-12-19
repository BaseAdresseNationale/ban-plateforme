import rascal from 'rascal'

import { type BalRow, publishConfirmed, retryPolicy } from '@ban/rabbitmq'

import parseBalForBan from './parseBalForBan.js'
import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'
import { handleReportImport } from './reports/consumer.js'
import { reportSubscriptions } from './reports/rabbitmq.js'

type BalUploadedMessage = {
  id: string
  payload: string
  filename?: string
}

function assertBalUploadedMessage(content: unknown): asserts content is BalUploadedMessage {
  if (!content || typeof content !== 'object') {
    throw new Error('Invalid bal.uploaded message: expected an object')
  }

  const message = content as Record<string, unknown>

  if (typeof message.id !== 'string' || message.id.length === 0) {
    throw new Error('Invalid bal.uploaded message: missing id')
  }

  if (typeof message.payload !== 'string' || message.payload.length === 0) {
    throw new Error('Invalid bal.uploaded message: missing CSV payload')
  }

  if (typeof message.filename !== 'undefined' && typeof message.filename !== 'string') {
    throw new Error('Invalid bal.uploaded message: filename must be a string')
  }
}

async function main() {
  try {
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    const reportSubscription = await broker.subscribe(reportSubscriptions.imports)
    reportSubscription.on('message', async (message, content, ackOrNack) => {
      await handleReportImport(broker, content, ackOrNack, message.properties.headers ?? {})
    })
    const subscription = await broker.subscribe(subscriptions.balUploaded)
    subscription.on('message', async (_message, content, ackOrNack) => {
      let id: string
      let rows: BalRow[]
      try {
        assertBalUploadedMessage(content)
        id = content.id
        rows = await parseBalForBan(content.payload)
      } catch (err) {
        console.error('[bal-parser] Lecture ou validation de la BAL impossible')
        ackOrNack(err as Error)
        return
      }

      console.log('[bal-parser] BAL parsée avec', rows.length, 'lignes')
      try {
        await publishConfirmed(broker, publications.dispatchEnrichments, { id, rows })
      } catch {
        console.error('[bal-parser] Envoi aux enrichisseurs non confirmé')
        ackOrNack(new Error('Enrichment dispatch failed'), {
          strategy: 'nack',
          requeue: true,
          defer: retryPolicy.delayMs,
        })
        return
      }

      ackOrNack()
    })

    console.log('[bal-parser] En écoute...')
  } catch (err) {
    console.error('[bal-parser] Erreur:', err)
    process.exit(1)
  }
}

await main()
