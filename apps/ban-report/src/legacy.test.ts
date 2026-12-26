import { expect, it } from 'vitest'

import { eventHash } from './event.js'
import { envelope, legacyRevisionEvent } from './legacy.js'

const body = { revisionId: 'revision-fictional', cog: '2A999', status: 'warning' }
it('maps legacy fields and keeps retry identity independent from reception time', () => {
  const first = legacyRevisionEvent(body, 'stable-key', new Date('2026-01-01T00:00:00Z'))
  const replay = legacyRevisionEvent(body, 'stable-key', new Date('2026-01-02T00:00:00Z'))
  expect(first.occurredAt).toBe('2026-01-01T00:00:00.000Z')
  expect(eventHash(first, true)).toBe(eventHash(replay, true))
  expect(eventHash(first)).not.toBe(eventHash(replay))
  expect(eventHash(first, true)).not.toBe(
    eventHash(legacyRevisionEvent({ ...body, status: 'error' }, 'stable-key', new Date()), true),
  )
})
it('does not deduplicate separate events merely sharing a revision', () => {
  expect(legacyRevisionEvent(body, undefined, new Date()).eventId).not.toBe(
    legacyRevisionEvent(body, undefined, new Date()).eventId,
  )
})
it('rejects missing revisions, invalid body and invalid retry keys', () => {
  for (const input of [null, [], {}, { ...body, cog: 'bad' }, { ...body, status: 'invalid' }])
    expect(() => legacyRevisionEvent(input, undefined, new Date())).toThrow()
  expect(() => legacyRevisionEvent(body, 'bad\nkey', new Date())).toThrow()
})
it('keeps the historic JSON envelope and ISO dates', () => {
  expect(
    envelope(201, 'Révision enregistrée avec succès', { id: 'fictional' }, new Date('2026-01-01Z')),
  ).toEqual({
    date: '2026-01-01T00:00:00.000Z',
    status: 'success',
    message: 'Révision enregistrée avec succès',
    response: { id: 'fictional' },
  })
})

it('rejects invalid falsy fields and preserves empty text', () => {
  for (const patch of [
    { districtId: false },
    { districtId: '' },
    { districtName: 0 },
    { message: false },
  ]) {
    expect(() => legacyRevisionEvent({ ...body, ...patch }, undefined, new Date())).toThrow()
  }
  expect(
    legacyRevisionEvent({ ...body, message: '', districtName: '' }, undefined, new Date()),
  ).toMatchObject({ message: '', districtName: '' })
})
