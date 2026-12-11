import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createAlertProxy } from './index.js'

const token = 'fictional-internal-token-000000000000'
const date = '2026-01-01T00:00:00Z'
const envelope = (response: unknown) => ({ date, status: 'success', message: 'unused', response })
function fixture(fetch: typeof globalThis.fetch) {
  const router = createAlertProxy({
    baseUrl: 'http://127.0.0.1:1',
    internalToken: token,
    clientTokens: [],
    fetch,
    now: () => new Date(date),
  })
  const stack = (
    router as unknown as {
      stack: {
        route?: {
          path: string
          methods: Record<string, boolean>
          stack: { handle: RequestHandler }[]
        }
      }[]
    }
  ).stack
  return async (method = 'get', cogs: unknown = '2A999', body?: unknown) => {
    const result = { status: 0, body: undefined as unknown }
    const response = {
      status: (status: number) => {
        result.status = status
        return response
      },
      json: (body: unknown) => {
        result.body = body
        return response
      },
    }
    const handler = stack
      .find((layer) => layer.route?.path === '/statuts-communes' && layer.route.methods[method])
      ?.route?.stack.at(-1)?.handle
    if (!handler) throw new Error('Route missing')
    await handler(
      { query: { cogs }, body } as unknown as Request,
      response as unknown as Response,
      () => {},
    )
    return result
  }
}
it('keeps GET/POST public, authenticates the fixed internal target and strips private fields', async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new globalThis.Response(
        JSON.stringify(
          envelope({
            statuts: [
              {
                cog: '2A999',
                status: 'success',
                label: 'Valide',
                nbNumeros: 0,
                tauxCertifies: null,
                private: 'hidden',
              },
            ],
            private: 'hidden',
          }),
        ),
      ),
  )
  const read = fixture(transport)
  const get = await read(),
    post = await read('post', null, { cogs: ['2A999'] })
  expect(get.status).toBe(200)
  expect(post.body).toEqual(get.body)
  expect(JSON.stringify(get.body)).not.toContain('hidden')
  expect(String(transport.mock.calls[0][0])).toBe(
    'http://127.0.0.1:1/internal/alerts/statuts-communes?cogs=2A999',
  )
  expect(transport.mock.calls[1][1]?.body).toBe('{"cogs":["2A999"]}')
  for (const [, init] of transport.mock.calls)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Token ${token}`)
})
it('refuses non-string GET input without transport and preserves recognized validation messages', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () =>
        new globalThis.Response(
          JSON.stringify({ date, message: 'Maximum 1000 communes par requête', response: {} }),
          { status: 400 },
        ),
    )
  const read = fixture(transport)
  expect((await read('get', [])).status).toBe(400)
  expect(transport).not.toHaveBeenCalled()
  expect((await read()).body).toMatchObject({ message: 'Maximum 1000 communes par requête' })
})
it.each([
  { statuts: null },
  { statuts: [{ cog: '2A999', status: 'error', label: 'private SQL detail' }] },
  { statuts: [{ cog: '2A999', status: 'bad', label: 'bad' }] },
  { statuts: [{ cog: '2A999', status: 'error', label: 'Erreur', nbVoies: -1 }] },
  { statuts: Array(1001).fill({ cog: '2A999', status: 'success', label: 'Valide' }) },
])('rejects malformed or oversized lists without partial success', async (payload) => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new globalThis.Response(JSON.stringify(envelope(payload))))
  expect((await fixture(transport)()).status).toBe(500)
  expect(transport).toHaveBeenCalledOnce()
})
it('sanitizes backend failures and never retries', async () => {
  const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error('private URI credentials'))
  const result = await fixture(transport)()
  expect(result.status).toBe(500)
  expect(JSON.stringify(result.body)).not.toContain('private')
  expect(transport).toHaveBeenCalledOnce()
})
