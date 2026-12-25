import type { Enricher } from './contribution.js'
import type { Blockage } from './mongoStore.js'

// Le contrat opérationnel ne transporte ni données BAL ni identifiant de dépôt.
export function blockageEvent(item: Blockage, missing: Enricher[]) {
  const oversized = item.reason === 'ready-too-large'
  return {
    schemaVersion: 1,
    producer: 'merger',
    eventId: item.eventId.toHexString(),
    occurredAt: item.since.toISOString(),
    type: `merger.${item.reason}`,
    severity: oversized ? 'error' : 'warning',
    message: oversized
      ? 'Fusion BAL trop volumineuse pour RabbitMQ.'
      : `Contributions BAL en attente : ${missing.join(', ')}.`,
  }
}
