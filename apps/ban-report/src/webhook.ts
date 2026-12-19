import http from 'node:http'
import https from 'node:https'

import type { Delivery, DeliveryOutcome } from './deliveries.js'
import type { DestinationPolicy } from './destinations.js'
import { UnsafeDestination } from './destinations.js'
import type { ReportEvent } from './event.js'

export function webhookPayload(event: ReportEvent) {
  let message = event.message ?? (event.revisionId ? 'null' : '')
  try {
    message = `\`\`\`json\n${JSON.stringify(JSON.parse(message), null, 2)}\n\`\`\``
  } catch {
    message = `**${message}**`
  }
  // Un événement opérationnel ne crée ni faux COG ni fausse révision.
  return {
    text: [
      ...(event.cog ? [`- **COG:** ${event.cog}`] : []),
      ...(event.districtName || event.revisionId
        ? [`- **Commune:** ${event.districtName || 'N/A'}`]
        : []),
      `- **Status:** ${event.severity.toUpperCase()}`,
      ...(event.revisionId ? [`- **Revision:** ${event.revisionId}`] : []),
      `- **Date:** ${event.occurredAt}\n`,
      `- **Message :**\n${message}`,
    ].join('\n'),
  }
}
export function createWebhookSender(destination: DestinationPolicy) {
  return async (delivery: Delivery): Promise<DeliveryOutcome> => {
    let target: Awaited<ReturnType<DestinationPolicy>>
    try {
      target = await destination(delivery.webhookUrl)
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof UnsafeDestination ? 'destination_refused' : 'transport_failure',
      }
    }
    const data = Buffer.from(JSON.stringify(webhookPayload(delivery.event)))
    if (data.length > 128 * 1024) return { ok: false, reason: 'transport_failure' }
    return new Promise<DeliveryOutcome>((resolve) => {
      let settled = false
      const finish = (outcome: DeliveryOutcome) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(outcome)
      }
      const request = (target.url.protocol === 'https:' ? https : http).request(
        target.url,
        {
          method: 'POST',
          agent: false,
          family: target.family,
          maxHeaderSize: 16 * 1024,
          // Adresse épinglée ; Host/SNI et vérification TLS restent ceux de l'URL.
          lookup: (_hostname, options, callback) => {
            if (typeof options === 'object' && options.all)
              callback(null, [{ address: target.address, family: target.family }])
            else callback(null, target.address, target.family)
          },
          headers: {
            'content-type': 'application/json',
            'content-length': data.length,
            'user-agent': 'BAN-Alerts/1.0',
            'idempotency-key': delivery.id,
          },
        },
        (response) => {
          let size = 0
          response.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > 64 * 1024) {
              request.destroy()
              finish({ ok: false, reason: 'transport_failure' })
            }
          })
          response.once('error', () => finish({ ok: false, reason: 'transport_failure' }))
          response.once('end', () => {
            const status = response.statusCode ?? 500
            finish(
              status >= 200 && status < 300
                ? { ok: true, status }
                : { ok: false, reason: 'http_failure', status },
            )
          })
        },
      )
      const timer = setTimeout(() => {
        request.destroy()
        finish({ ok: false, reason: 'transport_failure' })
      }, 10000)
      request.once('error', () => finish({ ok: false, reason: 'transport_failure' }))
      request.end(data)
    })
  }
}
