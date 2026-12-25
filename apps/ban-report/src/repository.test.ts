import { describe, expect, it, vi } from 'vitest'

import { EventConflict, eventHash } from './event.js'
import type { Database } from './repository.js'
import { createEventRepository } from './repository.js'

const event = {
  schemaVersion: 1 as const,
  eventId: 'event-fictional',
  producer: 'test',
  type: 'operation.changed',
  severity: 'info' as const,
  occurredAt: '2026-01-01T00:00:00Z',
}
const stored = { id: '00000000-0000-4000-8000-000000000001', created_at: '2026-01-01T00:00:00Z' }

function fixture(duplicate = false, fingerprint = eventHash(event)) {
  const query = vi.fn(
    async (sql: string, _values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> => ({
      rows: sql.includes('INSERT INTO ban_report.event')
        ? duplicate
          ? []
          : [stored]
        : sql.includes('SELECT id, fingerprint')
          ? [{ ...stored, fingerprint }]
          : [],
    }),
  )
  const release = vi.fn()
  const database: Database = { query, connect: async () => ({ query, release }) }
  return { query, release, writer: createEventRepository(database) }
}
describe('transactional event repository', () => {
  it('persists operational events without creating any BAL revision', async () => {
    const f = fixture()
    expect(await f.writer.append(event)).toEqual({
      id: stored.id,
      createdAt: '2026-01-01T00:00:00.000Z',
      duplicate: false,
    })
    expect(f.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban.revisions'))).toBe(
      false,
    )
    const statements = f.query.mock.calls.map(([sql]) => sql.trim())
    expect(statements).toContain('COMMIT')
    expect(statements[1]).toContain('collector_version')
    expect(statements.at(-2)).toContain('INSERT INTO ban_report.delivery')
    expect(f.release).toHaveBeenCalledOnce()
  })
  it('preserves PostgreSQL timestamp precision on first receipt and replay', async () => {
    const createdAt = '2026-01-01T00:00:00.789Z'
    for (const duplicate of [true, false]) {
      const f = fixture(duplicate)
      f.query.mockImplementation(async (sql) => ({
        rows:
          duplicate && sql.includes('INSERT INTO ban_report.event')
            ? []
            : [{ ...stored, created_at: new Date(createdAt), fingerprint: eventHash(event) }],
      }))
      expect(await f.writer.append(event)).toMatchObject({ createdAt, duplicate })
    }
  })
  it('projects an actual revision in the same transaction', async () => {
    const f = fixture()
    await f.writer.append({ ...event, cog: '2A999', revisionId: 'revision-fictional' })
    const queries = f.query.mock.calls.map(([sql]) => sql.trim())
    expect(queries.findIndex((sql) => sql.includes('INSERT INTO ban.revisions'))).toBeLessThan(
      queries.indexOf('COMMIT'),
    )
  })
  it('returns the original id on replay without inserting another revision', async () => {
    const f = fixture(true)
    expect((await f.writer.append(event)).duplicate).toBe(true)
    expect(
      f.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban_report.delivery')),
    ).toBe(false)
    expect(f.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban.revisions'))).toBe(
      false,
    )
  })
  it('rolls back identity conflicts and releases its connection', async () => {
    const f = fixture(true, 'different')
    await expect(f.writer.append(event)).rejects.toThrow(EventConflict)
    expect(f.query.mock.calls.map(([sql]) => sql.trim())).toContain('ROLLBACK')
    expect(f.query.mock.calls.map(([sql]) => sql.trim())).not.toContain('COMMIT')
    expect(f.release).toHaveBeenCalledOnce()
  })
  it('rolls back if the revision projection fails', async () => {
    const f = fixture()
    f.query.mockImplementation(async (sql) => {
      if (sql.includes('INSERT INTO ban.revisions')) throw new Error('simulated database failure')
      return { rows: sql.includes('INSERT INTO ban_report.event') ? [stored] : [] }
    })
    await expect(
      f.writer.append({ ...event, cog: '2A999', revisionId: 'revision-fictional' }),
    ).rejects.toThrow()
    expect(f.query.mock.calls.map(([sql]) => sql.trim())).toContain('ROLLBACK')
  })
})
it('enqueues deliveries in the same transaction, never on a replay', async () => {
  const enqueue = vi.fn()
  const query = vi.fn().mockResolvedValue({ rows: [stored] })
  const writer = createEventRepository(
    { query, connect: async () => ({ query, release: vi.fn() }) },
    { enqueue },
  )
  await writer.append(event)
  expect(enqueue).toHaveBeenCalledOnce()
  expect(enqueue.mock.invocationCallOrder[0]).toBeLessThan(
    query.mock.invocationCallOrder.at(-1) ?? 0,
  )
  enqueue.mockRejectedValueOnce(new Error('delivery fixture failure'))
  await expect(writer.append({ ...event, eventId: 'another-fixture' })).rejects.toThrow(
    'fixture failure',
  )
  expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK')
  const duplicateQuery = vi.fn(async (sql: string) => ({
    rows: sql.includes('INSERT INTO ban_report.event')
      ? []
      : [{ ...stored, fingerprint: eventHash(event) }],
  }))
  await createEventRepository(
    { query: duplicateQuery, connect: async () => ({ query: duplicateQuery, release: vi.fn() }) },
    { enqueue },
  ).append(event)
  expect(enqueue).toHaveBeenCalledTimes(2)
})
