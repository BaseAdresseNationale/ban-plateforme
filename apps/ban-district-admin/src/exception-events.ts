export interface ExceptionEvent {
  schemaVersion: 1
  eventId: string
  producer: 'ban-district-admin'
  type: 'district.exception.added' | 'district.exception.removed'
  occurredAt: string
  severity: 'info'
  cog: string
  message: string
}

/** Contrat JSON du canal de notification ; aucune dépendance au code du diffuseur. */
export const parseExceptionEvent = (input: unknown): ExceptionEvent => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid exception notification')
  }
  const value = input as Record<string, unknown>
  if (
    value.schemaVersion !== 1 ||
    typeof value.eventId !== 'string' ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value.eventId) ||
    value.producer !== 'ban-district-admin' ||
    !['district.exception.added', 'district.exception.removed'].includes(String(value.type)) ||
    typeof value.occurredAt !== 'string' ||
    !value.occurredAt.endsWith('Z') ||
    !Number.isFinite(Date.parse(value.occurredAt)) ||
    value.severity !== 'info' ||
    typeof value.cog !== 'string' ||
    !/^(?:[0-9]{5}|2[AB][0-9]{3})$/.test(value.cog) ||
    typeof value.message !== 'string' ||
    value.message.length > 200
  ) {
    throw new Error('Invalid exception notification')
  }
  return {
    schemaVersion: 1,
    eventId: value.eventId,
    producer: 'ban-district-admin',
    type: value.type as ExceptionEvent['type'],
    occurredAt: value.occurredAt,
    severity: 'info',
    cog: value.cog,
    message: value.message,
  }
}
