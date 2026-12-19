import type { ErrorRequestHandler } from 'express'
import express from 'express'
import multer from 'multer'

import { reportLimits } from '@ban/shared-lib'

import { authenticateReport, reportError, requireReportPermission } from './auth.js'
import { createReportExportHandlers } from './exports.js'
import { createReportHandlers } from './handlers.js'
import type { ReportAuthenticator, ReportRepository, ReportSqlClient } from './types.js'

export const reportBodyError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  const typed = error as { type?: string; code?: string }
  if (typed.type === 'entity.too.large' || typed.code === 'LIMIT_FILE_SIZE') {
    reportError(res, 413, 'Report import exceeds 20 MiB')
  } else if (typed.type === 'charset.unsupported' || typed.type === 'encoding.unsupported') {
    reportError(res, 415, 'Unsupported request encoding')
  } else {
    reportError(res, 400, 'Invalid report request body')
  }
}

export const createChangeReportRouter = (options: {
  repository: ReportRepository
  authenticate: ReportAuthenticator
  sql: ReportSqlClient
}) => {
  const router = express.Router()
  const handlers = createReportHandlers(options.repository)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: reportLimits.bytes, files: 1, fields: 1, parts: 2, fieldSize: 16 },
  })
  router.use(authenticateReport(options.authenticate))
  router.post(
    '/',
    requireReportPermission('submit'),
    express.json({ limit: reportLimits.bytes, strict: true }),
    handlers.submit,
  )
  router.post(
    '/imports',
    requireReportPermission('submit'),
    upload.single('file'),
    express.raw({
      type: ['text/csv', 'application/x-ndjson', 'application/ndjson'],
      limit: reportLimits.bytes,
    }),
    handlers.upload,
  )
  router.get('/imports/:importId', requireReportPermission('read'), handlers.getImport)
  router.get(
    '/exports/:exportId',
    requireReportPermission('read'),
    createReportExportHandlers(options.sql).get,
  )
  router.get('/', requireReportPermission('read'), handlers.list)
  router.get('/:reportId', requireReportPermission('read'), handlers.get)
  router.use(reportBodyError)
  return router
}
