import { createHash } from 'node:crypto'

import type { RequestHandler, Response } from 'express'

import type {
  ReportAuthenticator,
  ReportPermission,
  ReportPrincipal,
  ReportSqlClient,
} from './types.js'

export const reportTokenHash = (token: string) => createHash('sha256').update(token).digest('hex')

export const createReportAuthenticator =
  (sql: ReportSqlClient): ReportAuthenticator =>
  async (token) => {
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null
    const result = await sql.query(
      `
    SELECT t.source_id, t.permissions
    FROM ban.report_token t
    JOIN ban.report_source s ON s.id = t.source_id
    WHERE t.token_hash = $1 AND t.active = true AND s.active = true
  `,
      [reportTokenHash(token)],
    )
    const row = result.rows[0]
    if (!row || typeof row.source_id !== 'string' || !Array.isArray(row.permissions)) return null
    return {
      sourceId: row.source_id,
      permissions: row.permissions.filter(
        (permission): permission is ReportPermission =>
          permission === 'submit' || permission === 'read',
      ),
    }
  }

export const reportError = (res: Response, status: number, message: string) =>
  res.status(status).json({
    date: new Date().toISOString(),
    status: 'error',
    message,
    response: {},
  })

export const authenticateReport =
  (authenticate: ReportAuthenticator): RequestHandler =>
  async (req, res, next) => {
    const header = req.get('authorization')
    const match = header?.match(/^Bearer ([A-Za-z0-9_-]{32})$/i)
    if (!match) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      reportError(res, 401, 'A valid report token is required')
      return
    }
    try {
      const principal = await authenticate(match[1])
      if (!principal) {
        res.setHeader('WWW-Authenticate', 'Bearer')
        reportError(res, 401, 'A valid report token is required')
        return
      }
      res.locals.reportPrincipal = principal
      next()
    } catch {
      reportError(res, 503, 'Report authentication is unavailable')
    }
  }

export const reportPrincipal = (res: Response): ReportPrincipal =>
  res.locals.reportPrincipal as ReportPrincipal

export const requireReportPermission =
  (permission: ReportPermission): RequestHandler =>
  (_req, res, next) => {
    if (!reportPrincipal(res)?.permissions.includes(permission)) {
      reportError(res, 403, 'The report token does not grant this permission')
      return
    }
    next()
  }
