import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import type { Response } from 'express'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createReportDemoRouter, demoPrefix } from './router.js'

const id = '11111111-1111-4111-8111-111111111111'
const token = 'z'.repeat(32)
let directory: string
let exportsDirectory: string
let file: string
let sibling: string

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'ban-demo-routes-'))
  exportsDirectory = path.join(directory, 'exports')
  await mkdir(exportsDirectory)
  await mkdir(path.join(directory, 'exports-extra'))
  file = path.join(exportsDirectory, 'report.ndjson')
  sibling = path.join(directory, 'exports-extra/report.ndjson')
  await writeFile(file, '{"demo":true}\n')
  await writeFile(sibling, '{"outside":true}\n')
  await symlink(sibling, path.join(exportsDirectory, 'escape.ndjson'))
})
afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

const invoke = async (input: {
  route: string
  enabled?: boolean
  authorization?: boolean
  permissions?: ('read' | 'submit')[]
  row?: Record<string, unknown>
  exportDirectory?: string
  unavailable?: boolean
}) => {
  const query = vi.fn().mockImplementation(async () => {
    if (input.unavailable) throw new Error('private SQL diagnostic')
    return { rows: input.row ? [input.row] : [] }
  })
  const authenticate = vi.fn().mockResolvedValue({
    sourceId: 'demo-01',
    permissions: input.permissions ?? ['read', 'submit'],
  })
  const app = express()
  app.use(
    demoPrefix,
    createReportDemoRouter({
      enabled: input.enabled ?? true,
      authenticate,
      sql: { query },
      exportDirectory: input.exportDirectory ?? exportsDirectory,
    }),
  )
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = demoPrefix + input.route
  req.headers = input.authorization === false ? {} : { authorization: `Bearer ${token}` }
  const res = new ServerResponse(req) as Response
  const finished = new Promise<{ status: number; body: string }>((resolve) => {
    res.end = ((chunk?: string | Buffer) => {
      resolve({ status: res.statusCode, body: chunk?.toString() ?? '' })
      return res
    }) as typeof res.end
    // Validate the selected file without opening a listening socket. Real HTTP
    // headers, bytes and browser downloads are checked in the opt-in recipe.
    const sendSelectedFile = (selected: string, options?: unknown) => {
      expect(path.isAbsolute(selected)).toBe(false)
      if (!options || typeof options !== 'object' || !('root' in options)) {
        throw new Error('Expected file response with a root directory')
      }
      if (typeof options.root !== 'string') throw new Error('Invalid root directory')
      res.end(readFileSync(path.join(options.root, selected)))
    }
    res.sendFile = sendSelectedFile
    res.download = (selected, _filename?: unknown, options?: unknown) => {
      sendSelectedFile(selected, options)
    }
  })
  app(req, res)
  req.push(null)
  return { ...(await finished), query, authenticate }
}

const summary = (counts: Record<string, unknown>[], accepted = 7) => ({
  status: 'success',
  total: accepted,
  accepted,
  errors: [],
  counts,
})

describe('demo routes', () => {
  it('hides the pages and endpoints entirely when disabled', async () => {
    for (const route of [
      '/submit',
      '/example.csv',
      `/imports/${id}/summary`,
      `/exports/${id}/download`,
    ]) {
      const result = await invoke({ route, enabled: false })
      expect(result.status).toBe(404)
      expect(result.authenticate).not.toHaveBeenCalled()
      expect(result.query).not.toHaveBeenCalled()
    }
  })

  it('serves the shared page shell without a server-side token', async () => {
    const result = await invoke({ route: '/reports', authorization: false })
    expect(result.status).toBe(200)
    expect(result.body).toContain('Signalements d’une commune')
    expect(result.body).toContain('dsfr.min.css')
    expect(result.body).not.toContain(token)
  })

  it('requires authentication and the read permission before querying', async () => {
    for (const route of [`/imports/${id}/summary`, `/exports/${id}/download`]) {
      const absent = await invoke({ route, authorization: false })
      expect(absent.status).toBe(401)
      expect(absent.query).not.toHaveBeenCalled()
      const forbidden = await invoke({ route, permissions: ['submit'] })
      expect(forbidden.status).toBe(403)
      expect(forbidden.query).not.toHaveBeenCalled()
    }
  })

  it('validates identifiers and query parameters', async () => {
    for (const route of [
      '/imports/invalid/summary',
      `/imports/${id}/summary?source=other`,
      '/exports/invalid/download',
      `/exports/${id}/download?path=private`,
    ]) {
      const result = await invoke({ route })
      expect(result.status).toBe(400)
      expect(result.query).not.toHaveBeenCalled()
    }
  })

  it('enforces source ownership in both queries and returns 404 for absent resources', async () => {
    for (const route of [`/imports/${id}/summary`, `/exports/${id}/download`]) {
      const result = await invoke({ route })
      expect(result.status).toBe(404)
      expect(result.query).toHaveBeenCalledWith(expect.stringContaining('source_id=$2'), [
        id,
        'demo-01',
      ])
    }
  })

  it('counts new proposals separately from already known proposals', async () => {
    const result = await invoke({
      route: `/imports/${id}/summary`,
      row: summary([
        { type: 'address', operation: 'update', count: 2 },
        { type: 'toponym', operation: 'create', count: 1 },
      ]),
    })
    expect(result.status).toBe(200)
    const value = JSON.parse(result.body).response
    expect(value.newCount).toBe(3)
    expect(value.alreadyKnown).toBe(4)
    expect(value.newReports.address.update).toBe(2)
    expect(value.newReports.toponym.create).toBe(1)
    expect(value.newReports.district.disable).toBe(0)
    const repeated = await invoke({ route: `/imports/${id}/summary`, row: summary([]) })
    expect(JSON.parse(repeated.body).response).toMatchObject({ newCount: 0, alreadyKnown: 7 })
  })

  it('keeps processing distinct from final and partially accepted imports', async () => {
    const pending = await invoke({
      route: `/imports/${id}/summary`,
      row: { ...summary([]), status: 'processing' },
    })
    expect(pending.status).toBe(409)
    const errors = [{ row: 3, code: 'invalid_report', message: 'Proposition invalide' }]
    const partial = await invoke({
      route: `/imports/${id}/summary`,
      row: { ...summary([], 0), status: 'error', total: 1, errors },
    })
    expect(JSON.parse(partial.body).response).toMatchObject({ newCount: 0, errors })
  })

  it('streams only successful local exports contained in the configured directory', async () => {
    const result = await invoke({
      route: `/exports/${id}/download`,
      row: {
        status: 'success',
        report: { output: { storage: 'local', path: file } },
      },
    })
    expect(result.status).toBe(200)
    expect(result.body).toBe('{"demo":true}\n')
    for (const selected of [
      sibling,
      path.join(exportsDirectory, 'escape.ndjson'),
      path.join(exportsDirectory, 'missing.ndjson'),
      exportsDirectory,
    ]) {
      const denied = await invoke({
        route: `/exports/${id}/download`,
        row: {
          status: 'success',
          report: { output: { storage: 'local', path: selected } },
        },
      })
      expect(denied.status).toBe(404)
      expect(denied.body).not.toContain('outside')
    }
  })

  it('does not expose unfinished, remote-only or incorrectly configured downloads', async () => {
    for (const row of [
      { status: 'pending', report: {} },
      { status: 'success', report: { output: { storage: 's3', path: file } } },
      { status: 'success', report: null },
    ]) {
      const result = await invoke({ route: `/exports/${id}/download`, row })
      expect(result.status).toBe(409)
    }
    const result = await invoke({
      route: `/exports/${id}/download`,
      exportDirectory: 'relative',
      row: { status: 'success', report: { output: { storage: 'local', path: file } } },
    })
    expect(result.status).toBe(409)
  })

  it('does not return SQL diagnostics', async () => {
    for (const route of [`/imports/${id}/summary`, `/exports/${id}/download`]) {
      const result = await invoke({ route, unavailable: true })
      expect(result.status).toBe(503)
      expect(result.body).not.toContain('private SQL')
    }
  })
})
