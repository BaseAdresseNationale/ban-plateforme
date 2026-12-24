import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'

import express from 'express'
import multer from 'multer'

import { logger } from '@ban/tools'

import { BrokerUnavailable, publishRabbitMqMessage } from '../../rabbitmq.broker.js'
import { publications } from '../../rabbitmq.config.js'

const createBalId = () => `bal--${new Date().toISOString().replaceAll(':', '-')}--${randomUUID()}`

export function createBalRouter(uploadDirectory = 'uploads/', publish = publishRabbitMqMessage) {
  const router = express.Router()
  const upload = multer({ dest: uploadDirectory })

  router.post('/bal/file', upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).send('No file uploaded')

    try {
      const payload = await fs.readFile(req.file.path, 'utf8')
      await publish(publications.legacyBalUploaded, {
        id: createBalId(),
        payload,
        filename: req.file.originalname,
      })
      logger.info('[ban-core-api] BAL fichier envoyée')
      res.status(202).json({ status: 'queued', source: 'file' })
    } catch (error) {
      if (error instanceof BrokerUnavailable)
        return res.status(503).json({ error: 'Publication BAL indisponible' })
      logger.error('[ban-core-api] Erreur fichier')
      res.status(500).send({ error: 'Erreur traitement BAL' })
    } finally {
      await fs.unlink(req.file.path)
    }
  })

  router.post('/bal/text', express.text(), async (req, res) => {
    if (!req.body) return res.status(400).send('No BAL data provided')

    try {
      await publish(publications.balUploaded, {
        id: createBalId(),
        payload: req.body,
        filename: 'via-text-body.csv',
      })
      logger.info('[ban-core-api] BAL texte envoyée')
      res.status(202).json({ status: 'queued', source: 'text' })
    } catch (error) {
      if (error instanceof BrokerUnavailable)
        return res.status(503).json({ error: 'Publication BAL indisponible' })
      logger.error('[ban-core-api] Erreur texte')
      res.status(500).json({ error: 'Erreur traitement BAL' })
    }
  })

  return router
}
