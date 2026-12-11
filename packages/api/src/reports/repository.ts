import { createHash } from 'node:crypto'

import type { Pool } from 'pg'

import type {
  ReportImportError,
  ReportImportFormat,
  ReportRecord,
  ReportStatus,
  ReportType,
} from '@ban/shared-lib'

export const reportTable: Record<ReportType, string> = {
  address: 'ban.address_s',
  toponym: 'ban.common_toponym_s',
  district: 'ban.district_s',
}
type Row = Record<string, unknown>
const iso = (value: unknown) => new Date(value as string | Date).toISOString()
export const reportFromRow = (row: Row): ReportRecord => ({
  id: row.id as string,
  importId: row.import_id as string,
  sourceId: row.source_id as string,
  type: row.type as ReportType,
  targetId: row.target_id as string,
  districtId: row.district_id as string,
  operation: row.operation as ReportRecord['operation'],
  status: row.status as ReportStatus,
  author: row.author as string | null,
  externalRef: row.external_ref as string | null,
  reportedAt: row.reported_at ? iso(row.reported_at) : null,
  receivedAt: iso(row.received_at),
  updatedAt: iso(row.updated_at),
  revision: row.revision as number,
  changes: row.changes as ReportRecord['changes'],
  base: row.base as ReportRecord['base'],
  submittedChanges: row.submitted_changes as ReportRecord['changes'],
  proposal: row.proposal as ReportRecord['proposal'],
  positionMode: row.position_mode as ReportRecord['positionMode'],
})

export interface ReportImportJob {
  id: string
  sourceId: string
  format: ReportImportFormat
  status: 'pending' | 'processing' | 'success' | 'partial' | 'error'
  total: number
  accepted: number
  errors: ReportImportError[]
  receivedAt: string
  updatedAt: string
}
const importFromRow = (row: Row): ReportImportJob => ({
  id: row.id as string,
  sourceId: row.source_id as string,
  format: row.format as ReportImportFormat,
  status: row.status as ReportImportJob['status'],
  total: row.total as number,
  accepted: row.accepted as number,
  errors: row.errors as ReportImportError[],
  receivedAt: iso(row.received_at),
  updatedAt: iso(row.updated_at),
})

/** Queries only: constructing the repository never opens an additional connection. */
export class ChangeReportRepository {
  constructor(private readonly pool: Pool) {}

  async createImport(input: {
    id: string
    sourceId: string
    format: ReportImportFormat
    payload: string
    receivedAt: string
  }): Promise<ReportImportJob> {
    const hash = createHash('sha256').update(input.payload).digest('hex')
    const result = await this.pool.query(
      `INSERT INTO ban.report_import
      (id,source_id,format,payload,payload_hash,received_at)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [input.id, input.sourceId, input.format, input.payload, hash, input.receivedAt],
    )
    return importFromRow(result.rows[0])
  }

  async getImport(id: string, sourceId: string): Promise<ReportImportJob | null> {
    const result = await this.pool.query(
      'SELECT * FROM ban.report_import WHERE id=$1 AND source_id=$2',
      [id, sourceId],
    )
    return result.rows[0] ? importFromRow(result.rows[0]) : null
  }

  async get(id: string): Promise<ReportRecord | null> {
    const result = await this.pool.query('SELECT * FROM ban.change_report WHERE id=$1', [id])
    return result.rows[0] ? reportFromRow(result.rows[0]) : null
  }

  async list(input: {
    communeInsee?: string
    status?: ReportStatus
    limit: number
    cursor?: string
  }): Promise<{ items: ReportRecord[]; nextCursor: string | null }> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new Error('Invalid report page size')
    }
    const result = await this.pool.query(
      `SELECT r.* FROM ban.change_report r
      LEFT JOIN ban.district d ON d.id=r.district_id
      WHERE ($1::text IS NULL OR COALESCE(d.meta #>> '{insee,cog}',
        (SELECT ds.proposal->>'inseeCode' FROM ban.district_s ds
          WHERE ds.target_id=r.district_id AND ds.operation='create' AND ds.status='pending'
          ORDER BY ds.received_at,ds.id LIMIT 1))=$1)
      AND ($2::text IS NULL OR r.status=$2)
      AND ($3::uuid IS NULL OR r.id > $3::uuid)
      ORDER BY r.id LIMIT $4`,
      [input.communeInsee ?? null, input.status ?? null, input.cursor ?? null, input.limit + 1],
    )
    const page = result.rows.slice(0, input.limit).map(reportFromRow)
    const lastReport = page.at(-1)
    return {
      items: page,
      nextCursor: result.rows.length > input.limit && lastReport ? lastReport.id : null,
    }
  }
}
