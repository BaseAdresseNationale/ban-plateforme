import type { Database } from './repository.js'

export const legacyCog = (value: string) =>
  /^(?:(?:0[1-9]|1\d|2[1-9]|[3-8]\d|9[0-5])\d{3}|2[AB]\d{3}|97[1-8]\d{2}|98[46-9]\d{2})$/.test(
    value,
  )
export function readLimit(value: unknown, fallback: number, maximum: number): number {
  if (value !== undefined && typeof value !== 'string') throw new Error('Invalid limit')
  const converted = value === undefined ? fallback : Number(value)
  const parsed = converted === 0 ? fallback : converted
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum)
    throw new Error('Invalid limit')
  return parsed
}

export interface ReportReader {
  commune(cog: string, limit: number): Promise<Record<string, unknown> | null>
  errors(limit: number): Promise<Record<string, unknown>[]>
  warnings(limit: number): Promise<Record<string, unknown>[]>
}

export const errorsQuery = `
WITH latest_revisions AS (
 SELECT DISTINCT ON (cog) cog, "districtId", "districtName", status, message,
   "createdAt", "revisionId"
 FROM ban.revisions WHERE status IN ('error','warning','success')
 ORDER BY cog, "createdAt" DESC
)
SELECT * FROM latest_revisions WHERE status='error' ORDER BY "createdAt" DESC LIMIT $1`

export const warningsQuery = `
WITH latest_revisions AS (
 SELECT DISTINCT ON (cog) cog, "districtId", "districtName", "revisionId", "createdAt"
 FROM ban.revisions WHERE status IN ('error','warning','success')
 ORDER BY cog, "createdAt" DESC
), revision_statuses AS (
 SELECT lr.cog, lr."districtId", lr."districtName", lr."revisionId", lr."createdAt",
   bool_or(br.status='warning') AS has_warning
 FROM latest_revisions lr INNER JOIN ban.revisions br ON lr."revisionId"=br."revisionId"
 GROUP BY lr.cog,lr."districtId",lr."districtName",lr."revisionId",lr."createdAt"
)
SELECT DISTINCT ON (br.status,br."revisionId",br.cog)
 br.id,br."revisionId",br.cog,br."districtName",br."districtId",br.status,br.message,br."createdAt"
FROM ban.revisions br
INNER JOIN revision_statuses rs ON rs."revisionId"=br."revisionId"
WHERE rs.has_warning=true AND br.status='warning'
ORDER BY br.status,br."revisionId",br.cog,br."createdAt" DESC LIMIT $1`

export function createReportReader(database: Pick<Database, 'query'>): ReportReader {
  return {
    async commune(cog, limit) {
      const { rows } = await database.query(
        `
        SELECT id,"revisionId",status,"districtName",message,"createdAt"
        FROM ban.revisions WHERE cog=$1 ORDER BY "createdAt" DESC LIMIT $2`,
        [cog, limit],
      )
      if (rows.length === 0) return null
      const name = rows[0].districtName
      return {
        commune: {
          code: cog,
          ...(typeof name === 'string' && name.trim() ? { nom: name.trim() } : {}),
        },
        revisions_recentes: rows,
      }
    },
    async errors(limit) {
      return (await database.query(errorsQuery, [limit])).rows
    },
    async warnings(limit) {
      return (await database.query(warningsQuery, [limit])).rows
    },
  }
}
