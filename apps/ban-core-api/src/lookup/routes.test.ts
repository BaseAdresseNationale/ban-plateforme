import express from 'express'
import { describe, expect, it, vi } from 'vitest'

import { createLookupRoutes, validLookupId } from './routes.js'
import { payloads, request } from './test-support.js'

const app = (read = vi.fn().mockResolvedValue(payloads.address)) => {
  const application = express()
  application.use('/api/lookup/v1', createLookupRoutes(read))
  return application
}

describe('lookup V1 HTTP route', () => {
  it('returns a direct prepared historical payload without a new envelope', async () => {
    const read = vi.fn().mockResolvedValue(payloads.address)
    expect(await request(app(read), '/api/lookup/v1/96001_a001_00012')).toEqual({
      status: 200,
      body: payloads.address,
    })
    expect(read).toHaveBeenCalledExactlyOnceWith('96001_a001_00012')
  })
  it('preserves literal Unicode, punctuation and URL-encoded slash aliases', async () => {
    const id = '96001_a001_00012_étage\u0085 / bis'
    const read = vi.fn().mockResolvedValue(payloads.address)
    expect((await request(app(read), `/api/lookup/v1/${encodeURIComponent(id)}`)).status).toBe(200)
    expect(read).toHaveBeenCalledExactlyOnceWith(id)
  })
  it('returns a generic 404 for an unknown valid alias', async () => {
    expect(await request(app(vi.fn().mockResolvedValue(null)), '/api/lookup/v1/unknown')).toEqual({
      status: 404,
      body: { code: 404, message: 'Objet BAN introuvable' },
    })
  })
  it.each(['?latest=true', '?version=2', '?id[]=other', '?__proto__[hidden]=ignored'])(
    'rejects unsupported query parameters %s',
    async (query) => {
      const read = vi.fn()
      expect((await request(app(read), `/api/lookup/v1/96001${query}`)).status).toBe(400)
      expect(read).not.toHaveBeenCalled()
    },
  )
  it.each([
    '/api/lookup/v1/',
    '/api/lookup/v1/%00',
    '/api/lookup/v1/%7F',
    '/api/lookup/v1/%FF',
    `/api/lookup/v1/${'a'.repeat(513)}`,
  ])('rejects invalid identifier %s before reading', async (url) => {
    const read = vi.fn()
    expect((await request(app(read), url)).status).toBe(400)
    expect(read).not.toHaveBeenCalled()
  })
  it('accepts the exact Unicode length limit without case normalization', () => {
    expect(validLookupId('é'.repeat(512))).toBe(true)
    expect(validLookupId('\u0085')).toBe(true)
    expect(validLookupId('😀'.repeat(512))).toBe(true)
    expect(validLookupId('é'.repeat(513))).toBe(false)
  })
  it('masks Mongo errors and preserves the historical code/message error format', async () => {
    expect(
      await request(
        app(vi.fn().mockRejectedValue(new Error('private Mongo URI'))),
        '/api/lookup/v1/96001',
      ),
    ).toEqual({ status: 503, body: { code: 503, message: 'Lookup temporairement indisponible' } })
  })
  it('does not expose the old URL, V2, latest or write methods', async () => {
    for (const url of [
      '/lookup/96001',
      '/api/lookup/v2/96001',
      '/api/lookup/latest/96001',
      '/api/lookup/96001',
    ])
      expect((await request(app(), url)).status).toBe(404)
    expect((await request(app(), '/api/lookup/v1/96001', 'POST')).status).toBe(404)
  })
})
