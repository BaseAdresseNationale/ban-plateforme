import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import type { Request, Response } from 'express'

import type { ReportOperation, ReportType } from '@ban/shared-lib'
import { reportUuid } from '@ban/shared-lib'

import { reportError, reportPrincipal } from '../routes/change-reports/auth.js'
import type { ReportSqlClient } from '../routes/change-reports/types.js'

type Counts = Record<ReportType, Record<ReportOperation, number>>
const emptyCounts = (): Counts => ({
  address: { create: 0, update: 0, disable: 0 },
  toponym: { create: 0, update: 0, disable: 0 },
  district: { create: 0, update: 0, disable: 0 },
})

const identifier = (req: Request, name: string) => {
  if (Object.keys(req.query).length) return null
  const parsed = reportUuid.safeParse(req.params[name])
  return parsed.success ? parsed.data : null
}

export const createDemoHandlers = (sql: ReportSqlClient, exportDirectory?: string) => ({
  summary: async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    const id = identifier(req, 'importId')
    if (!id) return reportError(res, 400, 'Identifiant d’import invalide.')
    try {
      // One snapshot: the final import counters and its newly inserted proposals agree.
      const { rows } = await sql.query(
        `SELECT i.status,i.total,i.accepted,i.errors,
        COALESCE((SELECT jsonb_agg(to_jsonb(c)) FROM (
          SELECT type,operation,count(*)::integer AS count FROM ban.change_report
          WHERE import_id=i.id AND source_id=i.source_id GROUP BY type,operation
        ) c),'[]'::jsonb) AS counts
        FROM ban.report_import i WHERE i.id=$1 AND i.source_id=$2`,
        [id, reportPrincipal(res).sourceId],
      )
      const job = rows[0]
      if (!job) return reportError(res, 404, 'Import introuvable.')
      if (!['success', 'partial', 'error'].includes(String(job.status))) {
        return reportError(res, 409, 'Le bilan sera disponible après le traitement.')
      }
      const newReports = emptyCounts()
      let newCount = 0
      for (const row of job.counts as {
        type: ReportType
        operation: ReportOperation
        count: number
      }[]) {
        newReports[row.type][row.operation] = row.count
        newCount += row.count
      }
      const accepted = Number(job.accepted)
      if (newCount > accepted) throw new Error('Inconsistent import counters')
      return res.json({
        status: 'success',
        response: {
          id,
          status: job.status,
          total: Number(job.total),
          accepted,
          newReports,
          newCount,
          alreadyKnown: accepted - newCount,
          errors: job.errors,
        },
      })
    } catch {
      return reportError(res, 503, 'Le bilan de l’import est indisponible.')
    }
  },

  download: async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    const id = identifier(req, 'exportId')
    if (!id) return reportError(res, 400, 'Identifiant d’export invalide.')
    let job: Record<string, unknown> | undefined
    try {
      job = (
        await sql.query(
          `SELECT status,report FROM ban.report_export
        WHERE id=$1 AND source_id=$2`,
          [id, reportPrincipal(res).sourceId],
        )
      ).rows[0]
    } catch {
      return reportError(res, 503, 'L’export est indisponible.')
    }
    if (!job) return reportError(res, 404, 'Export introuvable.')
    const report = job.report as { output?: { storage?: string; path?: string } } | null
    const output = report?.output
    if (
      job.status !== 'success' ||
      !output ||
      !['local', 'both'].includes(output.storage || '') ||
      !exportDirectory ||
      !path.isAbsolute(exportDirectory)
    ) {
      return reportError(res, 409, 'Aucun fichier local téléchargeable n’est disponible.')
    }
    try {
      if (typeof output.path !== 'string' || !path.isAbsolute(output.path)) {
        return reportError(res, 404, 'Fichier indisponible.')
      }
      const root = await realpath(exportDirectory)
      const file = await realpath(output.path)
      const relative = path.relative(root, file)
      if (
        !relative ||
        relative.startsWith(`..${path.sep}`) ||
        relative === '..' ||
        path.isAbsolute(relative) ||
        path.extname(file) !== '.ndjson' ||
        !(await stat(file)).isFile()
      ) {
        return reportError(res, 404, 'Fichier indisponible.')
      }
      res.type('application/x-ndjson')
      return res.download(relative, path.basename(file), { root }, (error) => {
        if (!error) return
        if (res.headersSent) res.destroy()
        else reportError(res, 404, 'Fichier indisponible.')
      })
    } catch {
      return reportError(res, 404, 'Fichier indisponible.')
    }
  },
})
