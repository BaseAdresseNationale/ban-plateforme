import assert from 'node:assert/strict'

import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import type { ParsedReportBatch } from '@ban/shared-lib'

import { persistReportBatch } from './persist.js'

const importId = '11111111-1111-4111-8111-111111111111'
const addressId = '22222222-2222-4222-8222-222222222222'
const districtId = '33333333-3333-4333-8333-333333333333'
const toponymId = '44444444-4444-4444-8444-444444444444'
const receivedAt = '2026-12-01T10:00:00.000Z'
const base = {
  id: addressId,
  status: 'active',
  districtID: districtId,
  mainToponymID: toponymId,
  secondaryToponymIDs: [],
  labels: [],
  number: 10,
  certified: false,
  postalCodes: [],
  positions: [
    {
      type: 'entrance',
      geometry: { type: 'Point', coordinates: [2, 48] },
    },
  ],
}
const batch = (): ParsedReportBatch => ({
  version: 1,
  importId,
  sourceId: 'demo-01',
  receivedAt,
  total: 1,
  errors: [],
  reportRows: [12],
  reports: [
    {
      type: 'address',
      operation: 'update',
      targetId: addressId,
      districtId,
      changes: { number: 12 },
      externalRef: 'test-reference',
    },
  ],
})

const setup = (
  options: {
    jobStatus?: string
    jobSource?: string
    jobDate?: string
    current?: typeof base | null
    recipientActive?: boolean
    reference?: 'same' | 'different'
    failInsert?: boolean
    pendingParents?: boolean
  } = {},
) => {
  let fingerprint: unknown
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (sql.includes('FROM ban.report_import'))
      return {
        rows: [
          {
            source_id: options.jobSource ?? 'demo-01',
            received_at: options.jobDate ?? receivedAt,
            status: options.jobStatus ?? 'pending',
          },
        ],
      }
    if (sql.includes('INSERT INTO ban.report_reference')) {
      fingerprint = values[4]
      return { rows: options.reference ? [] : [{ report_id: values[2] }] }
    }
    if (sql.includes('SELECT input_hash'))
      return {
        rows: [{ input_hash: options.reference === 'same' ? fingerprint : 'different' }],
      }
    if (sql.includes('report_current_entity')) {
      return {
        rows: [
          {
            entity:
              values[0] === 'address'
                ? options.current === undefined
                  ? base
                  : options.current
                : values[0] === 'district'
                  ? options.recipientActive === false
                    ? null
                    : { id: districtId, status: 'active' }
                  : { id: toponymId, status: 'active' },
          },
        ],
      }
    }
    if (sql.includes('SELECT 1 FROM ban.change_report') && options.pendingParents) {
      return { rows: [{ exists: 1 }] }
    }
    if (options.failInsert && sql.includes('INSERT INTO ban.address_s')) {
      throw new Error('simulated unexpected database failure')
    }
    return { rows: [] }
  })
  const release = vi.fn()
  const connect = vi.fn().mockResolvedValue({ query, release })
  return { pool: { connect } as unknown as Pool, connect, query, release }
}

describe('persist report batch', () => {
  it('validates message bounds before acquiring a connection', async () => {
    for (const invalid of [
      { ...batch(), total: -1 },
      { ...batch(), reportRows: [] },
      { ...batch(), receivedAt: 'bad' },
      { ...batch(), sourceId: '' },
    ]) {
      const state = setup()
      await expect(persistReportBatch(state.pool, invalid)).rejects.toThrow()
      expect(state.connect).not.toHaveBeenCalled()
    }
  })

  it('binds source and receipt time to the durable job and never writes an impostor message', async () => {
    for (const options of [{ jobSource: 'other' }, { jobDate: '2026-12-01T11:00:00.000Z' }]) {
      const state = setup(options)
      await expect(persistReportBatch(state.pool, batch())).rejects.toThrow()
      expect(state.query).toHaveBeenLastCalledWith('ROLLBACK')
      expect(state.release).toHaveBeenCalledOnce()
      expect(state.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
    }
  })

  it('is idempotent when the same completed import message is consumed again', async () => {
    const state = setup({ jobStatus: 'success' })
    await persistReportBatch(state.pool, batch())
    expect(state.query).toHaveBeenLastCalledWith('COMMIT')
    expect(state.query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
  })

  it('stores the original proposal separately from copied contextual values', async () => {
    const state = setup({ current: { ...base, number: 12 } })
    await persistReportBatch(state.pool, batch())
    const insert = state.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO ban.address_s'))
    expect(insert).toBeDefined()
    assert.ok(insert)
    const values = insert[1] as unknown[]
    expect(values[7]).toBe('obsolete')
    expect(JSON.parse(values[12] as string)).toEqual({})
    expect(JSON.parse(values[13] as string)).toEqual({ number: 12 })
    expect(JSON.parse(values[15] as string)).toMatchObject({ number: 12 })
    expect(
      state.query.mock.calls.some(([sql]) =>
        /(?:INSERT INTO|UPDATE|DELETE FROM) ban\.address\b/.test(sql),
      ),
    ).toBe(false)
  })

  it('accepts a source-scoped reference replay without another record and rejects changed content', async () => {
    for (const reference of ['same', 'different'] as const) {
      const state = setup({ reference })
      await persistReportBatch(state.pool, batch())
      expect(
        state.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban.address_s')),
      ).toBe(false)
      const final = state.query.mock.calls.find(([sql]) =>
        sql.startsWith('UPDATE ban.report_import'),
      )
      assert.ok(final)
      assert.ok(final[1])
      expect(final[1][1]).toBe(reference === 'same' ? 'success' : 'error')
      if (reference === 'different') {
        expect(JSON.parse(final[1][4] as string)).toContainEqual({
          row: 12,
          code: 'external_ref_conflict',
          message: 'La référence externe désigne déjà une proposition différente',
        })
      }
    }
  })

  it('rolls back an invalid parent group and returns a row error without claiming database success', async () => {
    const state = setup({ recipientActive: false })
    await persistReportBatch(state.pool, batch())
    expect(state.query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT report_group')
    const final = state.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE ban.report_import'))
    assert.ok(final)
    assert.ok(final[1])
    expect(final[1][1]).toBe('error')
    expect(JSON.parse(final[1][4] as string)[0]).toMatchObject({
      row: 12,
      code: 'invalid_parent',
    })
  })

  it('can reuse a pending parent creation from a previous import by the same producer', async () => {
    const state = setup({ recipientActive: false, pendingParents: true })
    await persistReportBatch(state.pool, batch())
    const parentLookup = state.query.mock.calls.find(([sql]) =>
      sql.includes('SELECT 1 FROM ban.change_report'),
    )
    assert.ok(parentLookup)
    expect(parentLookup[0]).toContain('source_id = $1')
    expect(parentLookup[1]).toEqual(['demo-01', 'district', districtId])
    const insert = state.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO ban.address_s'))
    assert.ok(insert)
    assert.ok(insert[1])
    expect(insert[1][7]).toBe('pending')
  })

  it('rolls back the entire transaction on unexpected database errors', async () => {
    const state = setup({ failInsert: true })
    await expect(persistReportBatch(state.pool, batch())).rejects.toThrow('database failure')
    expect(state.query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(state.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false)
  })

  it('keeps absent targets as conflicts rather than applying or inventing a BAN object', async () => {
    const state = setup({ current: null })
    await persistReportBatch(state.pool, batch())
    const insert = state.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO ban.address_s'))
    assert.ok(insert)
    assert.ok(insert[1])
    expect(insert[1][7]).toBe('conflict')
    expect(insert[1][14]).toBeNull()
  })
})
