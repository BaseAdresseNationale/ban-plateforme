import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import express from 'express'

import { authenticateReport, requireReportPermission } from '../routes/change-reports/auth.js'
import type { ReportAuthenticator, ReportSqlClient } from '../routes/change-reports/types.js'
import { createDemoHandlers } from './handlers.js'

export const demoPrefix = '/demo/change-reports'
export const apiDirectory = fileURLToPath(new URL('../../', import.meta.url))

export interface DemoOptions {
  enabled: boolean
  authenticate: ReportAuthenticator
  sql: ReportSqlClient
  exportDirectory?: string
}

/** No listener, database connection or demo route is created when disabled. */
export const createReportDemoRouter = (options: DemoOptions) => {
  const router = express.Router()
  if (!options.enabled) {
    router.use((_req, res) => {
      res.sendStatus(404)
    })
    return router
  }
  const require = createRequire(import.meta.url)
  const dsfr = path.join(path.dirname(require.resolve('@gouvfr/dsfr/package.json')), 'dist')
  router.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    next()
  })
  router.use('/dsfr', express.static(dsfr, { index: false, dotfiles: 'deny' }))
  router.use(
    '/assets',
    express.static(path.join(apiDirectory, 'demo/assets'), {
      index: false,
      dotfiles: 'deny',
    }),
  )
  const handlers = createDemoHandlers(options.sql, options.exportDirectory)
  const authenticate = authenticateReport(options.authenticate)
  router.get(
    '/imports/:importId/summary',
    authenticate,
    requireReportPermission('read'),
    handlers.summary,
  )
  router.get(
    '/exports/:exportId/download',
    authenticate,
    requireReportPermission('read'),
    handlers.download,
  )
  router.get('/example.csv', (_req, res) => {
    const filename = 'reports-cocorico.1.5.csv'
    const root = path.resolve(apiDirectory, '../bal-parser/src/reports/fixtures')
    res.download(filename, filename, { root })
  })
  router.get(['/', '/submit', '/reports', '/report', '/exports'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.sendFile('index.html', { root: path.join(apiDirectory, 'demo') })
  })
  return router
}
