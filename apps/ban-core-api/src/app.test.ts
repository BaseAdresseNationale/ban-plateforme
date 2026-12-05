import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCoreApp } from './app.js'
import { payloads, request } from './lookup/test-support.js'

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
  const options = {
    lookup: vi.fn().mockResolvedValue(payloads.district),
    dataRoutes,
    reportRoutes,
    parseBalForBan: vi.fn().mockResolvedValue([{ __balRowIndex: 0 }]),
    publish: vi.fn().mockResolvedValue(undefined),
    publications: { default: 'parsed', legacyBalUploaded: 'legacy-upload', balUploaded: 'upload' },
    uploadDirectory: directory,
  }
  return { app: createCoreApp(options), options }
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
  it('preserves BAL text publication and its accepted status', async () => {
    const { app, options } = await setup()
    expect(await request(app, '/bal/text', 'POST', 'commune_insee;numero\n96001;12')).toEqual({
      status: 202,
      body: { status: 'queued', source: 'text' },
    })
    expect(options.publish).toHaveBeenCalledWith(
      'upload',
      expect.objectContaining({
        payload: 'commune_insee;numero\n96001;12',
        filename: 'via-text-body.csv',
      }),
    )
  })
  it('keeps BAL parsing publication separate from raw BAL upload', async () => {
    const { app, options } = await setup()
    expect((await request(app, '/send-bal', 'POST', 'fictive;csv')).status).toBe(200)
    expect(options.parseBalForBan).toHaveBeenCalledWith('fictive;csv')
    expect(options.publish).toHaveBeenCalledWith(
      'parsed',
      expect.objectContaining({ rows: [{ __balRowIndex: 0 }] }),
    )
  })
})
