import express from 'express'
import rascal from 'rascal'

import { logger } from '@ban/tools'

import { setRabbitMqBroker } from './rabbitmq.broker.js'
import { rabbitmqConfig } from './rabbitmq.config.js'
import { loadAccounts } from './routes/alerts/accounts.js'
import { createAlertProxy } from './routes/alerts/index.js'
import { createBalRouter } from './routes/bal/index.js'
import dataRoutes from './routes/data/index.js'
import healthRoutes from './routes/health/index.js'
import reportRoutes from './routes/reports/index.js'

const app = express()
const port = process.env.PORT || 3000

// Les alertes bornent leur propre corps avant le parser historique des autres routes.
if (process.env.BAN_REPORT_URL) {
  app.use(
    '/api/alerts',
    createAlertProxy({
      baseUrl: process.env.BAN_REPORT_URL,
      accounts: await loadAccounts(
        process.env.BAN_REPORT_ACCOUNTS_FILE,
        [process.env.BAN_REPORT_INTERNAL_TOKEN, process.env.DISTRICT_ADMIN_INTERNAL_TOKEN].filter(
          (token): token is string => Boolean(token),
        ),
      ),
      internalToken: process.env.BAN_REPORT_INTERNAL_TOKEN ?? '',
      otherInternalTokens: process.env.DISTRICT_ADMIN_INTERNAL_TOKEN
        ? [process.env.DISTRICT_ADMIN_INTERNAL_TOKEN]
        : [],
      clientTokens:
        process.env.BAN_API_AUTHORIZED_TOKENS?.split(',').map((token) => token.trim()) ?? [],
    }),
  )
}
app.use(express.json({ limit: '20mb' }))

app.get('/', (_req, res) => {
  res.send('Welcome to the BAN Core API')
})

app.use('/', healthRoutes)
app.use('/api/data', dataRoutes)
app.use('/api/reports', reportRoutes)
app.use('/', createBalRouter())

app.listen(port, async () => {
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
