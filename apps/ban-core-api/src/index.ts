import express from 'express'
import rascal from 'rascal'

import { logger } from '@ban/tools'

import { setRabbitMqBroker } from './rabbitmq.broker.js'
import { rabbitmqConfig } from './rabbitmq.config.js'
import { createBalRouter } from './routes/bal/index.js'
import dataRoutes from './routes/data/index.js'
import { createDistrictReadRouter } from './routes/district/index.js'
import { createDistrictReadRepository } from './routes/district/repository.js'
import healthRoutes from './routes/health/index.js'
import reportRoutes from './routes/reports/index.js'

const app = express()
const port = process.env.PORT || 3000
// Les imports historiques ont déjà chargé la configuration et le pool partagé.
const { pgPool } = await import('@ban/api')

app.use(express.json({ limit: '20mb' }))

app.get('/', (_req, res) => {
  res.send('Welcome to the BAN Core API')
})

app.use('/', healthRoutes)
app.use('/api/data', dataRoutes)
app.use('/api/district', createDistrictReadRouter(createDistrictReadRepository(pgPool)))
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
