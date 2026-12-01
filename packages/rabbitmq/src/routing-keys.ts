export const routingKeys = {
  balUploaded: 'bal.uploaded',
  balParsed: 'bal.parsed',
  balEnrich: 'bal.enrich',
  balBeautified: 'bal.enriched.beautifier',
  balEnrichedTargetKey: 'bal.enriched.target-key',
  balEnrichedOldDistrict: 'bal.enriched.old-district',
  balEnrichedAll: 'bal.enriched.*',
  balReady: 'bal.ready',
  exportRequested: 'export.requested',
  exportCompleted: 'export.completed',
  exportFailed: 'export.failed',
  reportImportRequested: 'report.import.requested',
  reportParsed: 'report.parsed',
  reportExportRequested: 'report.export.requested',
  retryAll: '#',
  deadLetterAll: '#',
} as const;

export const RABBITMQ_ROUTING_KEYS = routingKeys;

export type RabbitMqRoutingKey =
  typeof routingKeys[keyof typeof routingKeys];
