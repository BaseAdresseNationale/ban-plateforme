import assert from 'node:assert/strict'

import { describe, expect, it, vi } from 'vitest'

import { InvalidReportExportCommand } from './command.js'
import { executeReportExport } from './execute.js'
import { reportExportCommand } from './test-support.js'
import type { ReportExportPool } from './types.js'

const snapshot = '2026-12-01T02:00:00.000Z'
const output = {
  storage: 'local' as const,
  path: '/fixture/report.ndjson',
  size: 12,
  sha256: 'fixture',
}
const result = {
  output,
  stats: { count: 0, pending: 0, obsolete: 0, conflict: 0 },
  snapshotAt: snapshot,
}

const setup = (options: { lock?: boolean; status?: string; source?: string } = {}) => {
  const statements: string[] = []
  const query = vi.fn(async (sql: string) => {
    statements.push(sql)
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: options.lock !== false }] }
    if (sql.includes('SELECT id, source_id'))
      return {
        rows: [
          {
            id: reportExportCommand.id,
            source_id: options.source ?? reportExportCommand.sourceId,
            export_type: 'diff',
            departments: ['96'],
            status: options.status ?? 'pending',
          },
        ],
      }
    if (sql.includes('transaction_timestamp')) return { rows: [{ snapshot_at: snapshot }] }
    return { rows: [] }
  })
  const release = vi.fn()
  const client = { query, release }
  const pool = { connect: vi.fn(async () => client) } as unknown as ReportExportPool
  const generate = vi.fn(async () => result)
  return { pool, client, statements, generate }
}

describe('report export job execution', () => {
  it('holds a repeatable-read snapshot and announces success after storage completes', async () => {
    const state = setup()
    state.generate.mockImplementation(async () => {
      expect(state.statements.at(-1)).toContain('transaction_timestamp')
      expect(state.statements.some((sql) => sql.includes("status = 'success'"))).toBe(false)
      return result
    })
    await expect(
      executeReportExport(state.pool, reportExportCommand, state.generate),
    ).resolves.toBe('success')
    expect(state.statements).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const success = state.statements.findIndex((sql) => sql.includes("status = 'success'"))
    expect(success).toBeGreaterThan(state.statements.indexOf('COMMIT'))
    expect(state.client.release).toHaveBeenCalledWith(false)
  })

  it('does not generate duplicate deliveries while another worker holds the lock', async () => {
    const state = setup({ lock: false })
    await expect(
      executeReportExport(state.pool, reportExportCommand, state.generate),
    ).resolves.toBe('busy')
    expect(state.generate).not.toHaveBeenCalled()
    expect(state.statements).toHaveLength(1)
  })

  it('does not regenerate successful jobs and recovers interrupted processing jobs', async () => {
    const done = setup({ status: 'success' })
    await expect(executeReportExport(done.pool, reportExportCommand, done.generate)).resolves.toBe(
      'already-complete',
    )
    expect(done.generate).not.toHaveBeenCalled()
    const interrupted = setup({ status: 'processing' })
    await expect(
      executeReportExport(interrupted.pool, reportExportCommand, interrupted.generate),
    ).resolves.toBe('success')
    expect(interrupted.generate).toHaveBeenCalledOnce()
  })

  it('refuses a message whose source differs from the durable job', async () => {
    const state = setup({ source: 'other-fixture-producer' })
    await expect(
      executeReportExport(state.pool, reportExportCommand, state.generate),
    ).rejects.toThrow(InvalidReportExportCommand)
    expect(state.generate).not.toHaveBeenCalled()
    expect(state.statements.some((sql) => sql.includes('UPDATE'))).toBe(false)
  })

  it('rolls back a failed snapshot, reports a sanitized error and permits redelivery', async () => {
    const state = setup()
    state.generate.mockRejectedValue(new Error('fixture SQL or storage failure'))
    await expect(
      executeReportExport(state.pool, reportExportCommand, state.generate),
    ).rejects.toThrow('fixture SQL or storage failure')
    expect(state.statements).toContain('ROLLBACK')
    expect(state.statements.some((sql) => sql.includes("status = 'success'"))).toBe(false)
    expect(state.client.query).toHaveBeenCalledWith(expect.stringContaining("status = 'error'"), [
      reportExportCommand.id,
      '{"error":"report-export-failed"}',
    ])
  })

  it('discards a session if its advisory lock cannot be released', async () => {
    const state = setup()
    const original = state.client.query.getMockImplementation()
    assert.ok(original)
    state.client.query.mockImplementation(async (sql) => {
      if (sql.includes('pg_advisory_unlock')) throw new Error('fixture connection lost')
      return original(sql)
    })
    await executeReportExport(state.pool, reportExportCommand, state.generate)
    expect(state.client.release).toHaveBeenCalledWith(true)
  })
})
