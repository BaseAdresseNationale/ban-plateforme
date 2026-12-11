import { randomUUID } from 'node:crypto'
import type { Writable } from 'node:stream'

import { writeChunk } from '../export/helpers/write-chunk.js'
import type { ExportStorageConfig } from '../export/storage.js'
import { reportExportLine } from './format.js'
import type {
  ReportExportClient,
  ReportExportCommand,
  ReportExportRow,
  ReportExportStats,
} from './types.js'
import { REPORT_EXPORT_FETCH_SIZE, REPORT_EXPORT_FORMAT, REPORT_EXPORT_VERSION } from './types.js'

export const reportExportQuery = `
  WITH selected AS (
    SELECT r.*, r.received_at::text AS received_cursor,
      ban.report_current_entity(r.type, r.target_id) AS current,
      CASE r.type WHEN 'district' THEN CASE WHEN d.id IS NOT NULL THEN
        jsonb_build_object('labels',d.labels,'meta',d.meta) END
        WHEN 'toponym' THEN CASE WHEN t.id IS NOT NULL THEN
        jsonb_build_object('labels',t.labels,'meta',t.meta,'geometry',t.geometry) END
        ELSE CASE WHEN a.id IS NOT NULL THEN
        jsonb_build_object('labels',a.labels,'meta',a.meta,'positions',a.positions) END
      END AS metadata_entity,
      CASE WHEN r.operation = 'disable' THEN
        CASE r.type WHEN 'address' THEN 3 WHEN 'toponym' THEN 4 ELSE 5 END
      ELSE CASE r.type WHEN 'district' THEN 0 WHEN 'toponym' THEN 1 ELSE 2 END END AS sort_rank,
      COALESCE(d.meta->'insee'->>'cog', (
        SELECT candidate.proposal->>'inseeCode' FROM ban.district_s candidate
        WHERE candidate.target_id = r.district_id
          AND candidate.operation = 'create' AND candidate.status = 'pending'
        ORDER BY candidate.received_at DESC, candidate.id DESC LIMIT 1
      )) AS recipient_cog
    FROM ban.change_report r
    LEFT JOIN ban.district d ON d.id = r.district_id
    LEFT JOIN ban.common_toponym t ON r.type = 'toponym' AND t.id = r.target_id
    LEFT JOIN ban.address a ON r.type = 'address' AND a.id = r.target_id
  )
  SELECT * FROM selected
  WHERE CASE WHEN left(recipient_cog, 2) IN ('97', '98')
    THEN left(recipient_cog, 3) ELSE left(recipient_cog, 2) END = ANY($1::text[])
    AND ($2::integer IS NULL OR (sort_rank, received_at, id)
      > ($2::integer, $3::timestamptz, $4::uuid))
  ORDER BY sort_rank, received_at, id
  LIMIT $5::integer
`

/** The caller owns a repeatable-read transaction for the entire paginated stream. */
export const writeReportExport = async (
  client: ReportExportClient,
  command: ReportExportCommand,
  snapshotAt: string,
  output: Writable,
  signal: AbortSignal,
): Promise<ReportExportStats> => {
  const stats: ReportExportStats = { count: 0, pending: 0, obsolete: 0, conflict: 0 }
  await writeChunk(
    output,
    `${JSON.stringify({
      meta: {
        note: 'stream-start',
        format: REPORT_EXPORT_FORMAT,
        formatVersion: REPORT_EXPORT_VERSION,
        exportType: command.exportType,
        snapshotAt,
        departments: command.departments,
      },
    })}\n`,
    signal,
  )
  let cursor: ReportExportRow | undefined
  while (true) {
    signal.throwIfAborted()
    const result = await client.query<ReportExportRow>(reportExportQuery, [
      command.departments,
      cursor?.sort_rank ?? null,
      cursor?.received_cursor ?? null,
      cursor?.id ?? null,
      REPORT_EXPORT_FETCH_SIZE,
    ])
    for (const row of result.rows) {
      const line = reportExportLine(row, command.exportType, snapshotAt)
      await writeChunk(output, `${JSON.stringify(line)}\n`, signal)
      stats.count += 1
      stats[line.report.status] += 1
    }
    if (result.rows.length < REPORT_EXPORT_FETCH_SIZE) break
    cursor = result.rows.at(-1)
  }
  await writeChunk(
    output,
    `${JSON.stringify({
      meta: {
        note: 'stream-end',
        generatedAt: new Date().toISOString(),
        stats,
      },
    })}\n`,
    signal,
  )
  return stats
}

const parisDate = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export const generateReportExport = async (
  client: ReportExportClient,
  command: ReportExportCommand,
  snapshotAt: string,
  config?: ExportStorageConfig,
) => {
  // Loading the pure formatter or consumer must not initialize storage/configuration.
  const { getExportStorageConfig, streamArtifact } = await import('../export/storage.js')
  const referenceDate = parisDate.format(new Date(snapshotAt))
  const scope = command.departments.length === 1 ? `dep-${command.departments[0]}` : 'selection'
  // A retry never overwrites an artifact whose status could not be committed.
  const attempt = randomUUID().slice(0, 8)
  const timestamp = new Date(snapshotAt).toISOString().replaceAll(':', '-')
  const fileName = [
    `reports-${command.exportType}`,
    scope,
    timestamp,
    command.id,
    `${attempt}.ndjson`,
  ].join('--')
  const { value: stats, output } = await streamArtifact(
    {
      token: command.id,
      exportType: command.exportType,
      fileName,
      format: REPORT_EXPORT_FORMAT,
      referenceDate,
      referenceMonth: referenceDate.slice(0, 7),
    },
    (destination, signal) => writeReportExport(client, command, snapshotAt, destination, signal),
    config ?? getExportStorageConfig(),
  )
  return { output, stats, snapshotAt }
}
