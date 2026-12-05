import { randomUUID } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'

import type { Router } from 'express'
import express from 'express'
import multer from 'multer'

import type { LookupReader } from './lookup/repository.js'
import { createLookupRoutes } from './lookup/routes.js'

export interface CoreAppOptions {
  lookup: LookupReader
  dataRoutes: Router
  reportRoutes: Router
  parseBalForBan: (input: NodeJS.ReadableStream | string) => Promise<unknown[]>
  publish: (publication: string, message: unknown) => Promise<unknown>
  publications: { default: string; legacyBalUploaded: string; balUploaded: string }
  uploadDirectory?: string
  report?: (event: string) => void
}

/** App construction does not load environment files or open database/broker/listener connections. */
export const createCoreApp = (options: CoreAppOptions) => {
  const app = express()
  const upload = multer({ dest: options.uploadDirectory ?? 'uploads/' })
  const report = options.report ?? (() => {})
  app.use(express.json({ limit: '20mb' }))
  const createBalId = () => `bal--${new Date().toISOString().replaceAll(':', '-')}--${randomUUID()}`

  const createParsedBalMessage = (rows: unknown[]) => ({
    id: createBalId(),
    rows,
  })

  app.get('/', (_req, res) => {
    res.send('Welcome to the BAN Core API')
  })

  app.use('/api/data', options.dataRoutes)
  app.use('/api/reports', options.reportRoutes)
  app.use('/api/lookup/v1', createLookupRoutes(options.lookup))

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
      const rows = await options.parseBalForBan(fileStream)
      await options.publish(options.publications.default, createParsedBalMessage(rows))

      report('bal-parsed-published')
      res.status(200).json({ status: 'ok' })
    } catch {
      report('bal-parsing-or-publication-failed')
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
      const rows = await options.parseBalForBan(body)

      await options.publish(options.publications.default, createParsedBalMessage(rows))

      res.status(200).json({ status: 'ok' })
    } catch {
      report('bal-parsing-or-publication-failed')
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
      await options.publish(options.publications.legacyBalUploaded, message)

      report('bal-file-published')
      res.status(202).json({ status: 'queued', source: 'file' })
    } catch {
      report('bal-file-failed')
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
      await options.publish(options.publications.balUploaded, message)
      report('bal-text-published')
      res.status(202).json({ status: 'queued', source: 'text' })
    } catch {
      report('bal-text-failed')
      res.status(500).json({ error: 'Erreur traitement BAL' })
    }
  })

  return app
}
