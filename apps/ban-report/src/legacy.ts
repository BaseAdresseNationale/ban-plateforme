import { randomUUID } from 'node:crypto'

import type { ReportEvent } from './event.js'
import { InvalidEvent, isCog, parseEvent, record } from './event.js'

export const envelope = (status: number, message: string, response: unknown, now = new Date()) => ({
  date: now.toISOString(),
  status: status >= 200 && status < 300 ? 'success' : 'error',
  message,
  response,
})

export function legacyRevisionEvent(
  input: unknown,
  idempotencyKey: unknown,
  now: Date,
): ReportEvent {
  if (
    !record(input) ||
    typeof input.revisionId !== 'string' ||
    !input.revisionId.trim() ||
    !isCog(input.cog)
  )
    throw new InvalidEvent('Invalid revision')
  if (
    idempotencyKey !== undefined &&
    (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey))
  )
    throw new InvalidEvent('Invalid idempotency key')
  return parseEvent({
    schemaVersion: 1,
    eventId: idempotencyKey ?? randomUUID(),
    producer: 'legacy-http',
    type: 'bal.revision',
    occurredAt: now.toISOString(),
    revisionId: input.revisionId,
    cog: input.cog,
    districtName: input.districtName || null,
    districtId: input.districtId || null,
    severity: input.status,
    message: input.message || null,
  })
}
