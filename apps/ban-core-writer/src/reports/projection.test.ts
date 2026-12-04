import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { projectReports } from './projection.js'

describe('optional Mongo report projection', () => {
  it('retains the PostgreSQL queue on failure and replays the same Mongo document id', async () => {
    const statements: string[] = []
    const row = {
      id: 'report',
      import_id: 'import',
      source_id: 'source',
      type: 'address',
      operation: 'update',
      target_id: 'target',
      district_id: 'district',
      status: 'pending',
      author: null,
      external_ref: null,
      reported_at: null,
      received_at: new Date(),
      updated_at: new Date(),
      revision: 1,
      changes: {},
      submitted_changes: {},
      base: {},
      proposal: {},
      position_mode: null,
    }
    const pool = {
      connect: async () => ({
        async query(sql: string) {
          statements.push(sql)
          return {
            rows: sql.startsWith('SELECT id')
              ? [{ id: 'report' }]
              : sql.startsWith('SELECT *')
                ? [row]
                : [],
          }
        },
        release() {},
      }),
    } as unknown as Pool
    const updateOne = vi
      .fn()
      .mockRejectedValueOnce(new Error('Mongo unavailable'))
      .mockResolvedValueOnce({})
    await expect(projectReports(pool, { updateOne }, 1)).rejects.toThrow()
    expect(statements).toContain('ROLLBACK')
    expect(statements.some((sql) => sql.startsWith('DELETE'))).toBe(false)
    expect(await projectReports(pool, { updateOne }, 1)).toBe(1)
    expect(updateOne.mock.calls.map((args) => args[0])).toEqual([
      { _id: 'report' },
      { _id: 'report' },
    ])
    expect(statements.some((sql) => sql.startsWith('DELETE'))).toBe(true)
  })
})
