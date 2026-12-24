import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import type { Express, Request, Response } from 'express'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const publish = vi.hoisted(() => vi.fn())
vi.mock('../../rabbitmq.broker.js', async (original) => ({
  ...(await original<typeof import('../../rabbitmq.broker.js')>()),
  publishRabbitMqMessage: publish,
}))
vi.mock('@ban/tools', () => ({ logger: { info: vi.fn(), error: vi.fn() } }))

const { createBalRouter } = await import('./index.js')
const { BrokerUnavailable } = await import('../../rabbitmq.broker.js')
const { publications, rabbitmqConfig } = await import('../../rabbitmq.config.js')

const csv = '\uFEFFvoie_nom;numero\nRue fictive;1\n'
const boundary = 'ban-bal-test-boundary'
const multipart = Buffer.from(
  `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="essai.csv"\r\n` +
    `Content-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`,
)

// Vrai routage Express et vrai middleware multipart, sans socket ni service.
function request(app: Express, url: string, body = Buffer.alloc(0), type = 'text/plain') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = Object.assign(Readable.from(body.length ? [body] : []), {
      url,
      method: 'POST',
      headers: { 'content-type': type, 'content-length': String(body.length) },
    }) as Request
    const headers = new Map<string, string>()
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      removeHeader: (name: string) => headers.delete(name.toLowerCase()),
      end(this: Response, value?: Buffer | string) {
        resolve({ status: this.statusCode, body: value?.toString() ?? '' })
      },
    }) as unknown as Response
    app(req, res, (error?: unknown) => {
      if (error) reject(error)
      else resolve({ status: 404, body: '' })
    })
  })
}

describe('canonical BAL routes', () => {
  let directory: string
  let uploads: string
  let app: Express

  beforeEach(async () => {
    publish.mockReset().mockResolvedValue(undefined)
    directory = await mkdtemp(path.join(os.tmpdir(), 'ban-bal-http-'))
    uploads = path.join(directory, 'uploads')
    app = express()
    app.use(express.json({ limit: '20mb' }))
    app.use('/', createBalRouter(uploads))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('documents only canonical BAL inputs and publishes raw CSV toward the parser', async () => {
    const openapi = await readFile(new URL('../../../openapi.yaml', import.meta.url), 'utf8')
    expect(openapi).toContain('  /bal/file:')
    expect(openapi).toContain('  /bal/text:')
    for (const removed of ['/upload-bal', '/send-bal']) {
      expect(openapi).not.toContain(removed)
    }
    expect(rabbitmqConfig.vhosts['/'].publications).not.toHaveProperty('default')
    expect(rabbitmqConfig.vhosts['/'].publications[publications.balUploaded].routingKey).toBe(
      'bal.uploaded',
    )
  })

  it.each(['/upload-bal', '/send-bal'])(
    'returns 404 on retired %s without upload or publication',
    async (url) => {
      expect(
        await request(app, url, multipart, `multipart/form-data; boundary=${boundary}`),
      ).toEqual({
        status: 404,
        body: '',
      })
      expect(publish).not.toHaveBeenCalled()
      expect(await readdir(uploads)).toEqual([])
    },
  )

  it('keeps text middleware decoding and the historical 202 envelope', async () => {
    expect(await request(app, '/bal/text', Buffer.from(csv))).toEqual({
      status: 202,
      body: JSON.stringify({ status: 'queued', source: 'text' }),
    })
    expect(publish).toHaveBeenCalledExactlyOnceWith(publications.balUploaded, {
      id: expect.stringMatching(/^bal--.*--[\da-f-]{36}$/),
      payload: csv.slice(1),
      filename: 'via-text-body.csv',
    })
  })

  it('does not acknowledge text before its publication completes', async () => {
    let complete: (() => void) | undefined
    publish.mockReturnValue(new Promise<void>((resolve) => (complete = resolve)))
    let answered = false
    const result = request(app, '/bal/text', Buffer.from(csv)).then((response) => {
      answered = true
      return response
    })
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
    expect(answered).toBe(false)
    complete?.()
    expect((await result).status).toBe(202)
  })

  it('refuses empty text without publication and keeps its current body limit', async () => {
    expect(await request(app, '/bal/text')).toEqual({
      status: 400,
      body: 'No BAL data provided',
    })
    await expect(request(app, '/bal/text', Buffer.alloc(102_401, 'a'))).rejects.toMatchObject({
      status: 413,
      type: 'entity.too.large',
    })
    expect(publish).not.toHaveBeenCalled()
  })

  it('returns 500 on text publication failure instead of acknowledging the import', async () => {
    publish.mockRejectedValue(new Error('broker unavailable'))
    expect(await request(app, '/bal/text', Buffer.from(csv))).toEqual({
      status: 500,
      body: JSON.stringify({ error: 'Erreur traitement BAL' }),
    })
  })

  it('refuses a missing multipart file without publication', async () => {
    expect(await request(app, '/bal/file')).toEqual({ status: 400, body: 'No file uploaded' })
    expect(publish).not.toHaveBeenCalled()
  })
  it('refuses both BAL inputs without a broker confirmation and removes the upload', async () => {
    publish.mockRejectedValue(new BrokerUnavailable())
    const expected = {
      status: 503,
      body: JSON.stringify({ error: 'Publication BAL indisponible' }),
    }
    expect(await request(app, '/bal/text', Buffer.from(csv))).toEqual(expected)
    expect(
      await request(app, '/bal/file', multipart, `multipart/form-data; boundary=${boundary}`),
    ).toEqual(expected)
    await vi.waitFor(async () => expect(await readdir(uploads)).toEqual([]))
  })

  it.each([false, true])('cleans the upload after publication failure=%s', async (failure) => {
    if (failure) publish.mockRejectedValue(new Error('broker unavailable'))
    const result = await request(
      app,
      '/bal/file',
      multipart,
      `multipart/form-data; boundary=${boundary}`,
    )
    expect(result).toEqual({
      status: failure ? 500 : 202,
      body: JSON.stringify(
        failure ? { error: 'Erreur traitement BAL' } : { status: 'queued', source: 'file' },
      ),
    })
    expect(publish).toHaveBeenCalledExactlyOnceWith(publications.legacyBalUploaded, {
      id: expect.stringMatching(/^bal--.*--[\da-f-]{36}$/),
      payload: csv,
      filename: 'essai.csv',
    })
    await vi.waitFor(async () => expect(await readdir(uploads)).toEqual([]))
  })
})
