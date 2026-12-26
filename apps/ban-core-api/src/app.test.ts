import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCoreApp } from './app.js'
import { payloads, request } from './lookup/test-support.js'
import { publications } from './rabbitmq.config.js'
import { createBalRouter } from './routes/bal/index.js'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})
const setup = async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ban-api-unit-'))
  directories.push(directory)
  const dataRoutes = express.Router()
  dataRoutes.get('/full/96', (_req, res) => res.status(202).json({ source: 'existing-full' }))
  const reportRoutes = express.Router()
  reportRoutes.get('/exports/fictive', (_req, res) => res.json({ source: 'existing-reports' }))
  const publish = vi.fn().mockResolvedValue(undefined)
  const options = {
    lookup: vi.fn().mockResolvedValue(payloads.district),
    dataRoutes,
    reportRoutes,
    balRoutes: createBalRouter(directory, publish),
  }
  return { app: createCoreApp(options), options, publish, directory }
}
describe('standard API app assembly', () => {
  it('mounts lookup beside existing export and report routers', async () => {
    const { app } = await setup()
    expect((await request(app, '/api/lookup/v1/96001')).body).toEqual(payloads.district)
    expect(await request(app, '/api/data/full/96')).toEqual({
      status: 202,
      body: { source: 'existing-full' },
    })
    expect(await request(app, '/api/reports/exports/fictive')).toEqual({
      status: 200,
      body: { source: 'existing-reports' },
    })
    expect(await request(app, '/health')).toEqual({ status: 200, body: { status: 'ok' } })
    expect(await request<string>(app, '/ping')).toEqual({ status: 200, body: 'pong' })
  })
  it('exposes alerts only when configured and keeps the lookup route', async () => {
    const { app, options } = await setup()
    const path = '/api/alerts/errors-summary'
    expect((await request(app, path)).status).toBe(404)
    const alertRoutes = express.Router()
    alertRoutes.get('/errors-summary', (_req, res) => res.json({ total: 0 }))
    const enabled = createCoreApp({ ...options, alertRoutes })
    expect(await request(enabled, path)).toEqual({ status: 200, body: { total: 0 } })
    expect((await request(enabled, '/api/lookup/v1/96001')).body).toEqual(payloads.district)
  })
  it('preserves BAL text publication and its accepted status', async () => {
    const { app, publish } = await setup()
    expect(await request(app, '/bal/text', 'POST', 'commune_insee;numero\n96001;12')).toEqual({
      status: 202,
      body: { status: 'queued', source: 'text' },
    })
    expect(publish).toHaveBeenCalledWith(
      publications.balUploaded,
      expect.objectContaining({
        payload: 'commune_insee;numero\n96001;12',
        filename: 'via-text-body.csv',
      }),
    )
  })
  it.each(['/send-bal', '/upload-bal'])('does not reintroduce retired %s', async (url) => {
    const { app, options, publish, directory } = await setup()
    expect((await request(app, url, 'POST', 'fictive;csv')).status).toBe(404)
    expect(publish).not.toHaveBeenCalled()
    expect(options.lookup).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
  })
})
