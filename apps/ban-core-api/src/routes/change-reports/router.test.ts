import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

import express from 'express'
import { describe, expect, it, vi } from 'vitest'

import { createChangeReportRouter } from './router.js'
import type { ReportAuthenticator, ReportRepository } from './types.js'

const id = '11111111-1111-4111-8111-111111111111'
const token = 'z'.repeat(32)
const principal = { sourceId: 'demo-01', permissions: ['read', 'submit'] as ['read', 'submit'] }

// Invoke Express with HTTP streams in memory. No server listens and no socket connects.
const invoke = async (input: {
  method: string
  path: string
  body?: string
  authorization?: string
  authenticate?: ReportAuthenticator
}) => {
  const repository = {
    createImport: vi.fn().mockResolvedValue({ id, status: 'pending', format: 'json' }),
    getImport: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    get: vi.fn().mockResolvedValue(null),
  } satisfies ReportRepository
  const query = vi.fn().mockResolvedValue({ rows: [] })
  const authenticate = input.authenticate ?? vi.fn().mockResolvedValue(principal)
  const app = express()
  app.use(
    '/api/change-reports',
    createChangeReportRouter({
      repository,
      sql: { query },
      authenticate,
    }),
  )
  const req = new IncomingMessage(new Socket())
  req.method = input.method
  req.url = input.path
  req.headers = {
    'content-type': 'application/json',
    ...(input.authorization ? { authorization: input.authorization } : {}),
    ...(input.body ? { 'content-length': String(Buffer.byteLength(input.body)) } : {}),
  }
  const res = new ServerResponse(req)
  let output = ''
  const done = new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    res.end = ((chunk?: string | Buffer) => {
      output += chunk?.toString() ?? ''
      try {
        resolve({ status: res.statusCode, body: JSON.parse(output) })
      } catch (error) {
        reject(error)
      }
      return res
    }) as typeof res.end
  })
  app(req, res)
  if (input.body) req.push(input.body)
  req.push(null)
  return { ...(await done), repository, query }
}

describe('change report router', () => {
  it('authenticates before parsing a malformed JSON body', async () => {
    const result = await invoke({ method: 'POST', path: '/api/change-reports', body: '{' })
    expect(result.status).toBe(401)
    expect(result.repository.createImport).not.toHaveBeenCalled()
  })

  it('checks submit permission before parsing the body', async () => {
    const result = await invoke({
      method: 'POST',
      path: '/api/change-reports',
      body: '{',
      authorization: `Bearer ${token}`,
      authenticate: async () => ({ sourceId: 'demo-01', permissions: ['read'] }),
    })
    expect(result.status).toBe(403)
  })

  it('reports authenticated JSON parse failures and enforces the body limit', async () => {
    const malformed = await invoke({
      method: 'POST',
      path: '/api/change-reports',
      body: '{',
      authorization: `Bearer ${token}`,
    })
    expect(malformed.status).toBe(400)
    const oversized = await invoke({
      method: 'POST',
      path: '/api/change-reports',
      body: `"${'x'.repeat(20 * 1024 * 1024)}"`,
      authorization: `Bearer ${token}`,
    })
    expect(oversized.status).toBe(413)
    expect(oversized.repository.createImport).not.toHaveBeenCalled()
  })

  it('mounts private export status before the individual report route', async () => {
    const result = await invoke({
      method: 'GET',
      path: `/api/change-reports/exports/${id}`,
      authorization: `Bearer ${token}`,
    })
    expect(result.status).toBe(404)
    expect(result.query).toHaveBeenCalledWith(expect.stringContaining('ban.report_export'), [
      id,
      'demo-01',
    ])
    expect(result.repository.get).not.toHaveBeenCalled()
  })

  it('mounts the paginated list', async () => {
    const result = await invoke({
      method: 'GET',
      path: '/api/change-reports?commune_insee=96001',
      authorization: `Bearer ${token}`,
    })
    expect(result.status).toBe(200)
    expect(result.repository.list).toHaveBeenCalledWith({ communeInsee: '96001', limit: 50 })
  })
})
