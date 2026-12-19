import { randomUUID } from 'node:crypto'

import type { Request, Response } from 'express'
import express from 'express'

import { reportUuid } from '@ban/shared-lib'

import {
  authenticateReport,
  reportError,
  reportPrincipal,
  requireReportPermission,
} from './auth.js'
import type { ReportAuthenticator, ReportSqlClient } from './types.js'

export const reportExportDepartments = (value: unknown): string[] => {
  if (typeof value !== 'string' || value.length > 39) throw new Error('Invalid departments')
  const departments = value.split(',')
  if (
    !departments.length ||
    departments.length > 10 ||
    departments.some((department) => !/^(?:\d{2,3}|2[AB])$/.test(department))
  ) {
    throw new Error('Invalid departments')
  }
  return [...new Set(departments)]
}

export const createReportExportHandlers = (sql: ReportSqlClient) => ({
  enqueue: (exportType: 'full' | 'diff') => async (req: Request, res: Response) => {
    let departments: string[]
    try {
      if (Object.keys(req.query).length) throw new Error('Unsupported query')
      departments = reportExportDepartments(req.params.dep)
    } catch {
      return reportError(res, 400, 'Expected 1 to 10 department codes and no query')
    }
    const id = randomUUID()
    try {
      await sql.query(
        `
        INSERT INTO ban.report_export
          (id, source_id, export_type, departments, status, report, created_at, updated_at)
        VALUES ($1, $2, $3, $4, 'pending', '{}'::jsonb, now(), now())
      `,
        [id, reportPrincipal(res).sourceId, exportType, departments],
      )
      return res.status(202).json({
        date: new Date().toISOString(),
        status: 'success',
        message: 'Report export accepted',
        response: { id, status: 'pending', exportType },
      })
    } catch {
      return reportError(res, 503, 'Report export could not be accepted')
    }
  },
  get: async (req: Request, res: Response) => {
    const id = reportUuid.safeParse(req.params.exportId)
    if (!id.success || Object.keys(req.query).length) {
      return reportError(res, 400, 'Invalid export identifier or query')
    }
    try {
      const { rows } = await sql.query(
        `
        SELECT id, export_type AS "exportType", status, report,
          created_at AS "createdAt", updated_at AS "updatedAt"
        FROM ban.report_export WHERE id = $1 AND source_id = $2
      `,
        [id.data, reportPrincipal(res).sourceId],
      )
      return rows[0]
        ? res.status(200).json({
            date: new Date().toISOString(),
            status: 'success',
            message: 'Report export',
            response: rows[0],
          })
        : reportError(res, 404, 'Report export not found')
    } catch {
      return reportError(res, 503, 'Report export is unavailable')
    }
  },
})

export const createReportExportRouter = (options: {
  sql: ReportSqlClient
  authenticate: ReportAuthenticator
}) => {
  const router = express.Router()
  const handlers = createReportExportHandlers(options.sql)
  router.use(authenticateReport(options.authenticate), requireReportPermission('read'))
  router.get('/full/:dep', handlers.enqueue('full'))
  router.get('/diff/:dep', handlers.enqueue('diff'))
  return router
}
