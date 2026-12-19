import { describe, expect, it } from 'vitest'

import { parseExceptionEvent } from './exception-events.js'

const event = {
  schemaVersion: 1,
  eventId: '00000000-0000-4000-8000-000000000001',
  producer: 'ban-district-admin',
  type: 'district.exception.added',
  occurredAt: '2026-01-01T00:00:00.000Z',
  severity: 'info',
  cog: '96001',
  message: 'Exception de transfert ajoutée',
}

describe('exception notification wire contract', () => {
  it('retains the stable event without inventing a BAL revision or leaking extra properties', () => {
    expect(parseExceptionEvent({ ...event, token: 'synthetic private data' })).toEqual(event)
    expect(parseExceptionEvent(event)).not.toHaveProperty('revisionId')
  })

  it.each([
    { schemaVersion: 2 },
    { eventId: 'invalid' },
    { producer: 'other' },
    { occurredAt: 'invalid' },
    { severity: 'error' },
    { type: 'other' },
    { cog: 'invalid' },
    { message: 'x'.repeat(201) },
  ])('refuses malformed pending event data', (patch) => {
    expect(() => parseExceptionEvent({ ...event, ...patch })).toThrow()
  })
})
