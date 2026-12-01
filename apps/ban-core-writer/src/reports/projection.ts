import type { Pool } from 'pg'

import { reportFromRow } from '@ban/api/reports'

export interface ReportProjectionCollection {
  updateOne(
    filter: { _id: string },
    update: { $set: Record<string, unknown> },
    options: { upsert: true },
  ): Promise<unknown>
}

/** Queue-row locking serializes all projectors for the same report. */
export const projectReports = async (
  pool: Pool,
  collection: ReportProjectionCollection,
  limit = 100,
): Promise<number> => {
  let written = 0
  for (let index = 0; index < limit; index++) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const jobs = await client.query(`SELECT id FROM ban.report_projection
        ORDER BY queued_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)
      if (!jobs.rows.length) {
        await client.query('COMMIT')
        break
      }
      const id = jobs.rows[0].id as string
      const result = await client.query('SELECT * FROM ban.change_report WHERE id=$1', [id])
      if (result.rows[0]) {
        await collection.updateOne(
          { _id: id },
          { $set: { ...reportFromRow(result.rows[0]) } },
          { upsert: true },
        )
        written++
      }
      await client.query('DELETE FROM ban.report_projection WHERE id=$1', [id])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }
  return written
}
