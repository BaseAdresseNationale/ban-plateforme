import type { Pool } from 'pg'

import { reportFromRow, reportTable } from '@ban/api/reports'
import type { ReportType } from '@ban/shared-lib'
import { canonicalReportJson, evaluateReport } from '@ban/shared-lib'

import { loadReportEntity, reportParentsAvailable } from './persist.js'

/** Claim dirty targets and update only status/projection/revision, never the submitted proposal. */
export const reevaluateReports = async (pool: Pool, limit = 100): Promise<number> => {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error('Invalid recheck limit')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const dirty = await client.query<{ type: ReportType; target_id: string }>(
      `
      SELECT type,target_id FROM ban.report_recheck
      ORDER BY CASE type WHEN 'district' THEN 0 WHEN 'toponym' THEN 1 ELSE 2 END,target_id
      LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    )
    let updated = 0
    for (const target of dirty.rows) {
      const table = reportTable[target.type]
      if (!table) throw new Error('Invalid dirty report type')
      const reports = await client.query(
        `SELECT * FROM ${table}
        WHERE target_id=$1 AND status <> 'obsolete' ORDER BY id FOR UPDATE`,
        [target.target_id],
      )
      const current = await loadReportEntity(client, target.type, target.target_id)
      let changedParent = false
      for (const row of reports.rows) {
        const report = reportFromRow(row)
        const evaluation = evaluateReport(current, report)
        if (
          evaluation.status !== 'obsolete' &&
          !(await reportParentsAvailable(client, report, evaluation.proposal))
        ) {
          evaluation.status = 'conflict'
        }
        if (
          evaluation.status === report.status &&
          canonicalReportJson(evaluation.proposal) === canonicalReportJson(report.proposal)
        )
          continue
        await client.query(
          `UPDATE ${table} SET status=$2,proposal=$3::jsonb,
          revision=revision+1,updated_at=now() WHERE id=$1`,
          [
            report.id,
            evaluation.status,
            evaluation.proposal ? JSON.stringify(evaluation.proposal) : null,
          ],
        )
        await client.query(
          `INSERT INTO ban.report_projection(id) VALUES ($1)
          ON CONFLICT (id) DO UPDATE SET queued_at=now()`,
          [report.id],
        )
        updated++
        changedParent ||= target.type !== 'address'
      }
      await client.query('DELETE FROM ban.report_recheck WHERE type=$1 AND target_id=$2', [
        target.type,
        target.target_id,
      ])
      if (changedParent) {
        // A dependent proposal may have relied on a pending creation becoming conflicted.
        await client.query(
          `INSERT INTO ban.report_recheck(type,target_id)
          SELECT DISTINCT type,target_id FROM ban.change_report
          WHERE status <> 'obsolete' AND (district_id=$2
            OR proposal->>'mainToponymID'=$2::text
            OR proposal->'secondaryToponymIDs' ? $2::text)
          AND NOT (type=$1 AND target_id=$2) ON CONFLICT DO NOTHING`,
          [target.type, target.target_id],
        )
      }
    }
    await client.query('COMMIT')
    return updated
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
