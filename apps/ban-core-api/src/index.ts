import { randomUUID } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'

import express from 'express'
import multer from 'multer'
import rascal, { type BrokerAsPromised } from 'rascal'

import type { BalRow } from '@ban/rabbitmq'
import { logger } from '@ban/tools'

import { parseBalForBan } from './parseBalForBan.js'
import { setRabbitMqBroker } from './rabbitmq.broker.js'
import { publications, rabbitmqConfig } from './rabbitmq.config.js'
import { loadAccounts } from './routes/alerts/accounts.js'
import { createAlertProxy } from './routes/alerts/index.js'
import dataRoutes from './routes/data/index.js'
import reportRoutes from './routes/reports/index.js'

const upload = multer({ dest: 'uploads/' })
const app = express()
const port = process.env.PORT || 3000

let broker: Awaited<ReturnType<typeof BrokerAsPromised.create>>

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

const createBalId = () => `bal--${new Date().toISOString().replaceAll(':', '-')}--${randomUUID()}`

const createParsedBalMessage = (rows: BalRow[]) => ({
  id: createBalId(),
  rows,
})

app.get('/', (_req, res) => {
  res.send('Welcome to the BAN Core API')
})

app.use('/api/data', dataRoutes)
app.use('/api/reports', reportRoutes)

// -------------------------
//-- TEST & INTERNAL ROUTES --
//-------------------------

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' })
})

app.post('/upload-bal', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).send('No file uploaded')

  try {
    const fileStream = fsSync.createReadStream(req.file.path, { encoding: 'utf8' })
    const rows = await parseBalForBan(fileStream)
    await broker.publish(publications.default, createParsedBalMessage(rows))

    logger.info('[ban-core-api] Fichier BAL envoyé vers RabbitMQ')
    res.status(200).json({ status: 'ok' })
  } catch (error) {
    logger.error('[ban-core-api] Erreur parsing ou publication:', error)
    res.status(500).json({ error: 'Erreur traitement BAL' })
  } finally {
    await fs.unlink(req.file.path)
  }
})

app.post('/send-bal', express.text(), async (req, res) => {
  // get the body from the request
  // Assuming the body is sent as JSON
  const body = req.body

  try {
    const rows = await parseBalForBan(body)
    logger.info('JSON result', rows)

    await broker.publish(publications.default, createParsedBalMessage(rows))

    res.status(200).json({ status: 'ok' })
  } catch (error) {
    logger.error('[ban-core-api] Erreur parsing ou publication:', error)
    res.status(500).json({ error: 'Erreur traitement BAL en Body' })
  }
})

app.post('/bal/file', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).send('No file uploaded')

  try {
    const buffer = await fs.readFile(req.file.path, 'utf8')
    const message = {
      id: createBalId(),
      payload: buffer,
      filename: req.file.originalname,
    }
    await broker.publish(publications.legacyBalUploaded, message)
    logger.info('>>> bal.uploaded', message)
    logger.info('[ban-core-api] BAL fichier envoyée')
    res.status(202).json({ status: 'queued', source: 'file' })
  } catch (err) {
    logger.error('[ban-core-api] Erreur fichier :', err)
    res.status(500).send({ error: 'Erreur traitement BAL' })
  } finally {
    await fs.unlink(req.file.path)
  }
})

app.post('/bal/text', express.text(), async (req, res) => {
  const body = req.body
  if (!body) return res.status(400).send('No BAL data provided')

  try {
    const message = {
      id: createBalId(),
      payload: body,
      filename: 'via-text-body.csv',
    }
    // TODO AFTER
    await broker.publish(publications.balUploaded, message)
    logger.info('[ban-core-api] BAL texte envoyée')
    res.status(202).json({ status: 'queued', source: 'text' })
  } catch (err) {
    logger.error('[ban-core-api] Erreur text :', err)
    res.status(500).json({ error: 'Erreur traitement BAL' })
  }
})

app.listen(port, async () => {
  try {
    broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    setRabbitMqBroker(broker)
    logger.info(
      `[ban-core-api] API démarrée sur http://localhost:${port} et broker RabbitMQ connecté`,
    )
  } catch (error) {
    logger.error('[ban-core-api] Erreur de connexion au broker RabbitMQ:', error)
  }
})
