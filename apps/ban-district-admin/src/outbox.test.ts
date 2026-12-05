import { describe, expect, it, vi } from 'vitest'

import { createContextOutbox, pendingContextQuery } from './outbox.js'
import { administrativeUpdate } from './test-support.js'

const row = {
  district_id: administrativeUpdate.districtId,
  source_cog: '96001',
  reference: administrativeUpdate.reference,
  context: administrativeUpdate.context,
  content_hash: administrativeUpdate.contentHash,
  revision: '1',
}
function database(value: Record<string, unknown> | null = row) {
  const query = vi.fn(async (sql: string, _values?: unknown[]) => ({
    rows: sql === pendingContextQuery && value ? [value] : [],
  }))
  const release = vi.fn()
  return { query, release, connect: vi.fn().mockResolvedValue({ query, release }) }
}

describe('administrative context transactional outbox', () => {
  it('publishes the current complete context before deleting its pending revision', async () => {
    const db = database()
    const publish = vi.fn(async () => {
      expect(db.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false)
    })
    expect(await createContextOutbox(db).deliverOne(publish)).toBe(true)
    expect(publish).toHaveBeenCalledWith(administrativeUpdate)
    expect(db.query.mock.calls.at(-2)).toEqual([
      'DELETE FROM district_admin.outbox WHERE district_id = $1::uuid AND revision <= $2',
      [administrativeUpdate.districtId, 1],
    ])
    expect(db.query.mock.calls.at(-1)).toEqual(['COMMIT'])
    expect(db.release).toHaveBeenCalledOnce()
  })

  it('keeps pending state on failure or invalid provenance and releases the connection', async () => {
    for (const value of [row, { ...row, content_hash: '0'.repeat(64) }]) {
      const db = database(value)
      const publish = vi.fn().mockRejectedValue(new Error('Synthetic unavailable broker'))
      await expect(createContextOutbox(db).deliverOne(publish)).rejects.toThrow()
      expect(db.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false)
      expect(db.query.mock.calls.at(-1)).toEqual(['ROLLBACK'])
      expect(db.release).toHaveBeenCalledOnce()
    }
  })

  it('commits an empty queue without publishing and uses skip locked for concurrent relays', async () => {
    const db = database(null)
    const publish = vi.fn()
    expect(await createContextOutbox(db).deliverOne(publish)).toBe(false)
    expect(publish).not.toHaveBeenCalled()
    expect(pendingContextQuery).toContain('o.rejected_at IS NULL')
    expect(pendingContextQuery).toContain('FOR UPDATE OF o SKIP LOCKED')
  })

  it('commits a validation rejection without publishing or deleting the pending revision', async () => {
    const db = database()
    db.query.mockImplementation(async (sql) => ({
      rows:
        sql === pendingContextQuery
          ? [{ ...row, content_hash: '0'.repeat(64) }]
          : [{ revision: 1 }],
    }))
    const publish = vi.fn()
    await expect(createContextOutbox(db).deliverOne(publish)).rejects.toThrow(
      'Invalid pending context',
    )
    expect(publish).not.toHaveBeenCalled()
    expect(db.query.mock.calls.at(-2)).toEqual([
      expect.stringContaining('SET rejected_at'),
      [row.district_id, row.revision],
    ])
    expect(db.query.mock.calls.at(-1)).toEqual(['COMMIT'])
    expect(db.release).toHaveBeenCalledOnce()
  })
})
