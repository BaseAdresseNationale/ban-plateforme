import { createHash } from 'node:crypto'

import type { NotificationEvent } from '@ban/rabbitmq/report'

export const severities = ['success', 'error', 'warning', 'info'] as const
export type Severity = (typeof severities)[number]

export type ReportEvent = NotificationEvent

export class InvalidEvent extends Error {}
export class EventConflict extends Error {}
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
export const isCog = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:\d{5}|2[AB]\d{3})$/.test(value)
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)

const bounded = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maximum &&
  !/\p{Surrogate}/u.test(value) &&
  ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)

const fields = [
  'schemaVersion',
  'eventId',
  'producer',
  'type',
  'occurredAt',
  'severity',
  'cog',
  'districtId',
  'districtName',
  'revisionId',
  'message',
] as const

export function parseEvent(value: unknown): ReportEvent {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !fields.includes(key as (typeof fields)[number]))
  )
    throw new InvalidEvent('Invalid event')
  if (
    value.schemaVersion !== 1 ||
    !bounded(value.eventId, 128) ||
    !bounded(value.producer, 64) ||
    !/^[a-z][a-z0-9.-]*$/.test(value.producer) ||
    !bounded(value.type, 128) ||
    !/^[a-z][a-z0-9.-]*$/.test(value.type) ||
    typeof value.occurredAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.occurredAt) ||
    !Number.isFinite(Date.parse(value.occurredAt)) ||
    !severities.includes(value.severity as Severity)
  )
    throw new InvalidEvent('Invalid event')
  const canonicalTime = value.occurredAt.replace(
    /(?:\.(\d{1,3}))?Z$/,
    (_match, fraction: string | undefined) => `.${(fraction ?? '').padEnd(3, '0')}Z`,
  )
  if (new Date(value.occurredAt).toISOString() !== canonicalTime)
    throw new InvalidEvent('Invalid event date')
  for (const [key, maximum] of [
    ['districtName', 100],
    ['revisionId', 255],
    ['message', 20_000],
  ] as const) {
    const item = value[key]
    if (
      item !== undefined &&
      item !== null &&
      (typeof item !== 'string' ||
        item.length > maximum ||
        item.includes('\u0000') ||
        /\p{Surrogate}/u.test(item))
    )
      throw new InvalidEvent('Invalid event')
  }
  if (value.cog !== undefined && value.cog !== null && !isCog(value.cog))
    throw new InvalidEvent('Invalid commune')
  if (value.districtId !== undefined && value.districtId !== null && !isUuid(value.districtId))
    throw new InvalidEvent('Invalid district')
  if (
    value.revisionId !== undefined &&
    value.revisionId !== null &&
    (!bounded(value.revisionId, 255) || !isCog(value.cog))
  )
    throw new InvalidEvent('A revision requires a commune')
  return Object.fromEntries(
    fields.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]),
  ) as unknown as ReportEvent
}

// L'adaptateur historique génère seul l'horodatage et l'exclut de l'empreinte.
export function parseIncomingEvent(value: unknown): ReportEvent {
  const event = parseEvent(value)
  if (event.producer === 'legacy-http') throw new InvalidEvent('Reserved producer')
  return event
}

export const eventHash = (event: ReportEvent, generatedOccurredAt = false) => {
  const validated = parseEvent(event)
  const comparable = generatedOccurredAt ? { ...validated, occurredAt: undefined } : validated
  return createHash('sha256').update(JSON.stringify(comparable)).digest('hex')
}
