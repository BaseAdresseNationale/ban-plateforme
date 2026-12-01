import { InvalidReportExportCommand, parseReportExportCommand } from './command.js'
import { generateReportExport } from './generate.js'
import type { ReportExportCommand, ReportExportPool, ReportExportResult } from './types.js'

interface ExportJob extends Record<string, unknown> {
  id: string
  source_id: string
  export_type: 'full' | 'diff'
  departments: string[]
  status: 'pending' | 'processing' | 'success' | 'error'
}

export const executeReportExport = async (
  pool: ReportExportPool,
  command: ReportExportCommand,
  generate = generateReportExport,
): Promise<'success' | 'busy' | 'already-complete'> => {
  const client = await pool.connect()
  let locked = false
  let transaction = false
  let owned = false
  let discard = false
  try {
    const lock = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtextextended($1, 18031)) AS locked',
      [`report-export:${command.id}`],
    )
    locked = lock.rows[0]?.locked === true
    if (!locked) return 'busy'
    const jobs = await client.query<ExportJob>(
      `SELECT id, source_id, export_type, departments, status
        FROM ban.report_export WHERE id = $1`,
      [command.id],
    )
    const job = jobs.rows[0]
    if (!job) throw new InvalidReportExportCommand()
    const persisted = parseReportExportCommand({
      id: job.id,
      sourceId: job.source_id,
      exportType: job.export_type,
      departments: job.departments,
    })
    if (JSON.stringify(persisted) !== JSON.stringify(command)) {
      throw new InvalidReportExportCommand()
    }
    owned = true
    if (job.status === 'success') return 'already-complete'

    await client.query(
      `UPDATE ban.report_export
      SET status = 'processing', updated_at = clock_timestamp() WHERE id = $1`,
      [command.id],
    )
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    transaction = true
    await client.query("SET LOCAL statement_timeout = '60s'")
    const snapshot = await client.query<{ snapshot_at: Date | string }>(
      'SELECT transaction_timestamp() AS snapshot_at',
    )
    const snapshotAt = new Date(snapshot.rows[0].snapshot_at).toISOString()
    const result: ReportExportResult = await generate(client, command, snapshotAt)
    await client.query('COMMIT')
    transaction = false
    await client.query(
      `UPDATE ban.report_export
      SET status = 'success', report = $2::jsonb, updated_at = clock_timestamp()
      WHERE id = $1`,
      [command.id, JSON.stringify(result)],
    )
    return 'success'
  } catch (error) {
    if (transaction) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
    }
    if (owned) {
      try {
        await client.query(
          `UPDATE ban.report_export
          SET status = 'error', report = $2::jsonb, updated_at = clock_timestamp()
          WHERE id = $1`,
          [command.id, JSON.stringify({ error: 'report-export-failed' })],
        )
      } catch {
        /* A redelivery can recover an interrupted processing status. */
      }
    }
    throw error
  } finally {
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 18031))', [
          `report-export:${command.id}`,
        ])
      } catch {
        discard = true
      }
    }
    client.release(discard)
  }
}
