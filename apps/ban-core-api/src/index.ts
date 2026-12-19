import express from 'express'
import rascal from 'rascal'

import { ChangeReportRepository, pgPool } from '@ban/api'
import { logger } from '@ban/tools'

import { createReportDemoRouter, demoPrefix } from './demo/router.js'
import { setRabbitMqBroker } from './rabbitmq.broker.js'
import { rabbitmqConfig } from './rabbitmq.config.js'
import { createBalRouter } from './routes/bal/index.js'
import { createReportAuthenticator } from './routes/change-reports/auth.js'
import { createReportExportRouter } from './routes/change-reports/exports.js'
import { createChangeReportRouter } from './routes/change-reports/router.js'
import dataRoutes from './routes/data/index.js'
import healthRoutes from './routes/health/index.js'
import reportRoutes from './routes/reports/index.js'

const app = express()
const port = Number(process.env.PORT || 3000)
const host = process.env.HOST || '0.0.0.0'

const authenticateReports = createReportAuthenticator(pgPool)
app.use(
  demoPrefix,
  createReportDemoRouter({
    enabled: process.env.REPORT_DEMO_ENABLED === 'true',
    authenticate: authenticateReports,
    sql: pgPool,
    exportDirectory: process.env.EXPORT_OUTPUT_DIR,
  }),
)
app.use(
  '/api/change-reports',
  createChangeReportRouter({
    repository: new ChangeReportRepository(pgPool),
    authenticate: authenticateReports,
    sql: pgPool,
  }),
)
app.use(
  '/api/data/change-reports',
  createReportExportRouter({
    sql: pgPool,
    authenticate: authenticateReports,
  }),
)

app.use(express.json({ limit: '20mb' }))

app.get('/', (_req, res) => {
  res.send('Welcome to the BAN Core API')
})

app.use('/', healthRoutes)
app.use('/api/data', dataRoutes)
app.use('/api/reports', reportRoutes)
app.use('/', createBalRouter())

app.listen(port, host, async () => {
  try {
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    setRabbitMqBroker(broker)
    logger.info(
      `[ban-core-api] API démarrée sur http://localhost:${port} et broker RabbitMQ connecté`,
    )
  } catch (error) {
    logger.error('[ban-core-api] Erreur de connexion au broker RabbitMQ:', error)
  }
})
