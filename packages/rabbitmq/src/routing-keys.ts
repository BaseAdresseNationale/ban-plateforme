export const routingKeys = {
  balUploaded: 'bal.uploaded',
  balParsed: 'bal.parsed',
  balBeautified: 'bal.enriched.beautifier',
  balEnrichedTargetKey: 'bal.enriched.target-key',
  balEnrichedOldDistrict: 'bal.enriched.old-district',
  balEnrichedPostalCode: 'bal.enriched.postal-code',
  balEnrichedAdministrativeContext: 'bal.enriched.ban-district-admin',
  administrativeContextUpdated: 'district.administrative-context.updated',
  balEnrichedAll: 'bal.enriched.*',
  balReady: 'bal.ready',
  balLookupAccepted: 'bal.lookup.accepted',
  exportRequested: 'export.requested',
  exportCompleted: 'export.completed',
  exportFailed: 'export.failed',
  retryAll: '#',
  deadLetterAll: '#',
} as const

export const RABBITMQ_ROUTING_KEYS = routingKeys

export type RabbitMqRoutingKey = (typeof routingKeys)[keyof typeof routingKeys]
