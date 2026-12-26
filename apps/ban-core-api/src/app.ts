import type { Router } from 'express'
import express from 'express'

import type { LookupReader } from './lookup/repository.js'
import { createLookupRoutes } from './lookup/routes.js'
import type { HealthCheck } from './routes/health/index.js'
import healthRoutes from './routes/health/index.js'

export interface CoreAppOptions {
  alertRoutes?: Router
  health?: HealthCheck
  lookup: LookupReader
  dataRoutes: Router
  reportRoutes: Router
  balRoutes: Router
}

/** App construction does not load environment files or open database/broker/listener connections. */
export const createCoreApp = (options: CoreAppOptions) => {
  const app = express()
  app.locals.health = options.health
  // La collecte applique sa propre limite avant le parseur des autres routes.
  if (options.alertRoutes) app.use('/api/alerts', options.alertRoutes)
  app.use(express.json({ limit: '20mb' }))

  app.get('/', (_req, res) => {
    res.send('Welcome to the BAN Core API')
  })

  app.use('/', healthRoutes)
  app.use('/api/data', options.dataRoutes)
  app.use('/api/reports', options.reportRoutes)
  app.use('/api/lookup/v1', createLookupRoutes(options.lookup))

  app.use('/', options.balRoutes)

  return app
}
