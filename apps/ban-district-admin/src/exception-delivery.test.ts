import { describe, expect, it, vi } from 'vitest'

import { createExceptionDelivery, pendingExceptionEventQuery } from './exception-delivery.js'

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

const fixture = (rows = [{ id: event.eventId, event }]) => {
  const query = vi.fn(async (sql: string) => ({
    rows: sql === pendingExceptionEventQuery ? rows : [],
  }))
  const release = vi.fn()
  const client = { query, release }
  const database = { query, connect: vi.fn().mockResolvedValue(client) }
  return { query, release, delivery: createExceptionDelivery(database) }
}

describe('durable exception event delivery', () => {
  it('deletes only its locked event after the publisher has confirmed delivery', async () => {
    const { delivery, query, release } = fixture()
    const publish = vi.fn(async () => {
      expect(query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false)
    })
    expect(await delivery.deliverOne(publish)).toBe(true)
    expect(publish).toHaveBeenCalledWith(event)
    expect(query).toHaveBeenCalledWith(
      'DELETE FROM district_admin.exception_event_outbox WHERE id = $1::uuid',
      [event.eventId],
    )
    expect(query).toHaveBeenLastCalledWith('COMMIT')
    expect(release).toHaveBeenCalledOnce()
    expect(pendingExceptionEventQuery).toContain('SKIP LOCKED')
  })

  it('rolls back a failed publication and replays exactly the same persisted event', async () => {
    const { delivery, query, release } = fixture()
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error('synthetic broker failure'))
      .mockResolvedValue(undefined)
    await expect(delivery.deliverOne(publish)).rejects.toThrow()
    expect(query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false)
    expect(await delivery.deliverOne(publish)).toBe(true)
    expect(publish.mock.calls[0][0]).toEqual(publish.mock.calls[1][0])
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('commits an empty poll without publishing', async () => {
    const { delivery } = fixture([])
    const publish = vi.fn()
    expect(await delivery.deliverOne(publish)).toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })
})
