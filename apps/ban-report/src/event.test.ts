import { describe, expect, it } from 'vitest'

import { InvalidEvent, eventHash, parseEvent } from './event.js'

export const example = () => ({
  schemaVersion: 1 as const,
  eventId: 'fictional-operation',
  producer: 'ban-district-admin',
  type: 'district.exception.added',
  occurredAt: '2026-01-02T03:04:05.000Z',
  severity: 'info' as const,
  cog: '96001',
})

describe('notification event contract', () => {
  it('accepts operational events without an invented revision or commune', () => {
    expect(parseEvent({ ...example(), cog: null })).not.toHaveProperty('revisionId')
  })
  it('requires a commune for an actual BAL revision', () => {
    expect(() => parseEvent({ ...example(), revisionId: 'rev-fictional', cog: null })).toThrow(
      InvalidEvent,
    )
    expect(parseEvent({ ...example(), revisionId: 'rev-fictional' }).revisionId).toBe(
      'rev-fictional',
    )
  })
  it.each([
    '2026-02-31T00:00:00Z',
    '2026-01-01',
    '2026-01-01T24:00:00Z',
    '2026-01-01T00:00:00+01:00',
  ])('rejects invalid UTC date %s', (occurredAt) =>
    expect(() => parseEvent({ ...example(), occurredAt })).toThrow(InvalidEvent),
  )
  it.each(['2026-01-01T00:00:00Z', '2026-01-01T00:00:00.1Z', '2026-01-01T00:00:00.123Z'])(
    'accepts valid UTC precision %s',
    (occurredAt) => expect(parseEvent({ ...example(), occurredAt }).occurredAt).toBe(occurredAt),
  )
  it('rejects unknown fields, invalid severities and oversized bodies', () => {
    for (const patch of [
      { secret: 'never-recorded' },
      { severity: 'other' },
      { eventId: 'x'.repeat(129) },
      { message: 'x'.repeat(20_001) },
    ])
      expect(() => parseEvent({ ...example(), ...patch })).toThrow(InvalidEvent)
  })
  it('hashes fields canonically while preserving omitted versus null', () => {
    expect(eventHash(example())).toBe(eventHash({ ...example() }))
    expect(eventHash(example())).not.toBe(eventHash({ ...example(), message: null }))
    expect(eventHash(example())).not.toBe(
      eventHash({ ...example(), occurredAt: '2026-01-03T00:00:00Z' }),
    )
    expect(eventHash(example(), true)).toBe(
      eventHash({ ...example(), occurredAt: '2026-01-03T00:00:00Z' }, true),
    )
  })
})

it('rejects isolated UTF-16 surrogates but preserves well-formed pairs', () => {
  for (const field of ['eventId', 'districtName', 'message', 'revisionId']) {
    for (const text of ['\ud800', 'x\udcff'])
      expect(() => parseEvent({ ...example(), [field]: text })).toThrow(InvalidEvent)
  }
  expect(parseEvent({ ...example(), message: '\ud83d\udce8' }).message).toBe('📨')
})
