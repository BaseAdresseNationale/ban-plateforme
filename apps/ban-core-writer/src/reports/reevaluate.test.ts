import assert from 'node:assert/strict'

import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { reevaluateReports } from './reevaluate.js'

const id = '11111111-1111-4111-8111-111111111111'
const target = '22222222-2222-4222-8222-222222222222'
const district = '33333333-3333-4333-8333-333333333333'
const base = { id: target, status: 'active', districtID: district, number: 10, suffix: 'bis' }
const row = {
  id,
  import_id: id,
  source_id: 'demo-01',
  type: 'address',
  target_id: target,
  district_id: district,
  operation: 'update',
  status: 'pending',
  author: null,
  external_ref: null,
  reported_at: null,
  received_at: new Date('2026-12-01T10:00:00Z'),
  updated_at: new Date('2026-12-01T10:00:00Z'),
  revision: 1,
  changes: { number: 12 },
  submitted_changes: { number: 12 },
  base,
  proposal: { ...base, number: 12 },
  position_mode: null,
}

const setup = (current = base, failUpdate = false) => {
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM ban.report_recheck'))
      return { rows: [{ type: 'address', target_id: target }] }
    if (sql.includes('FROM ban.address_s')) return { rows: [row] }
    if (sql.includes('report_current_entity'))
      return {
        rows: [{ entity: values[0] === 'address' ? current : { id: district, status: 'active' } }],
      }
    if (failUpdate && sql.startsWith('UPDATE ban.address_s'))
      throw new Error('database unavailable')
    return { rows: [] }
  })
  const release = vi.fn()
  return { pool: { connect: async () => ({ query, release }) } as unknown as Pool, query, release }
}

describe('reevaluate reports', () => {
  it('clears dirty unchanged targets without incrementing revisions', async () => {
    const state = setup()
    expect(await reevaluateReports(state.pool)).toBe(0)
    expect(state.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE ban.address_s'))).toBe(
      false,
    )
    expect(state.query).toHaveBeenCalledWith(
      'DELETE FROM ban.report_recheck WHERE type=$1 AND target_id=$2',
      ['address', target],
    )
  })

  it('preserves independent BAN changes and queues a projection only when the exposed result changes', async () => {
    const state = setup({ ...base, suffix: 'ter' })
    expect(await reevaluateReports(state.pool)).toBe(1)
    const update = state.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE ban.address_s'))
    assert.ok(update)
    assert.ok(update[1])
    expect(update[1][1]).toBe('pending')
    expect(JSON.parse(update[1][2] as string)).toMatchObject({ number: 12, suffix: 'ter' })
    expect(update[0]).toContain('revision=revision+1')
    expect(update[0]).not.toContain('submitted_changes=')
    expect(state.query).toHaveBeenCalledWith(expect.stringContaining('ban.report_projection'), [id])
  })

  it('marks satisfied changes obsolete and incompatible changes conflicted', async () => {
    for (const [number, expected] of [
      [12, 'obsolete'],
      [14, 'conflict'],
    ] as const) {
      const state = setup({ ...base, number })
      expect(await reevaluateReports(state.pool)).toBe(1)
      const update = state.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE ban.address_s'))
      assert.ok(update)
      assert.ok(update[1])
      expect(update[1][1]).toBe(expected)
    }
  })

  it('rolls back and leaves the dirty target for retry after a storage failure', async () => {
    const state = setup({ ...base, number: 12 }, true)
    await expect(reevaluateReports(state.pool)).rejects.toThrow('database unavailable')
    expect(state.query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(
      state.query.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM ban.report_recheck')),
    ).toBe(false)
    expect(state.release).toHaveBeenCalledOnce()
  })

  it('rejects invalid limits before connecting', async () => {
    const connect = vi.fn()
    for (const limit of [0, -1, 1001, 1.5]) {
      await expect(reevaluateReports({ connect } as unknown as Pool, limit)).rejects.toThrow()
    }
    expect(connect).not.toHaveBeenCalled()
  })
})
