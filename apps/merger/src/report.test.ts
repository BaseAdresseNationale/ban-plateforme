import { ObjectId } from 'mongodb'
import { expect, it } from 'vitest'

import { blockageEvent } from './report.js'

it('reports only a stable operational event without deposit data', () => {
  const item = {
    eventId: new ObjectId(),
    since: new Date(0),
    reason: 'missing-contributions' as const,
  }
  expect(blockageEvent(item, ['postal-code'])).toEqual({
    schemaVersion: 1,
    producer: 'merger',
    eventId: item.eventId.toHexString(),
    occurredAt: item.since.toISOString(),
    type: 'merger.missing-contributions',
    severity: 'warning',
    message: 'Contributions BAL en attente : postal-code.',
  })
  expect(blockageEvent({ ...item, reason: 'ready-too-large' }, [])).toMatchObject({
    type: 'merger.ready-too-large',
    severity: 'error',
  })
})
