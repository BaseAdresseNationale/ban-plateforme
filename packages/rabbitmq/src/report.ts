export type { PublishBroker } from './publish-confirmed.js'
export { publishConfirmed } from './publish-confirmed.js'

export interface NotificationEvent {
  schemaVersion: 1
  eventId: string
  producer: string
  type: string
  occurredAt: string
  severity: 'success' | 'error' | 'warning' | 'info'
  cog?: string | null
  districtId?: string | null
  districtName?: string | null
  revisionId?: string | null
  message?: string | null
}

export const reportTopology = (prefix = 'ban.report') => ({
  exchange: `${prefix}.events`,
  routingKey: 'report.event.v1',
  queue: `${prefix}.collect`,
  retry: `${prefix}.collect.retry`,
  failed: `${prefix}.collect.failed`,
})
