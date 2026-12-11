import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createAlertProxy } from './index.js'

const internalToken = 'fictional-internal-token-000000000000',
  clientToken = 'fictional-public-token-00000000000000'
const publicToken = clientToken.padEnd(36, '0').slice(0, 36)
const now = () => new Date('2026-01-01T00:00:00Z')
function fixture(transport: typeof fetch, path = '/revisions') {
  const router = createAlertProxy({
    baseUrl: 'http://127.0.0.1:1',
    internalToken,
    clientTokens: [publicToken],
    fetch: transport,
    now,
  })
  const stack = (
    router as unknown as {
      stack: { route?: { path: string; stack: { handle: RequestHandler }[] } }[]
    }
  ).stack
  const handle = stack.find((layer) => layer.route?.path === path)?.route?.stack.at(-1)?.handle
  if (!handle) throw new Error('Route missing')
  return async (headers: Record<string, string>) => {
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
    await handle(
      {
        body: { revisionId: 'fictional', cog: '2A999', status: 'info' },
        params: { cog: '2A999' },
        query: {},
        get: (name: string) => headers[name.toLowerCase()],
      } as unknown as Request,
      response as unknown as Response,
      () => {},
    )
    return result
  }
}
it('uses an internal token distinct from the caller and forwards a stable retry key', async () => {
  const payload = {
    date: now().toISOString(),
    status: 'success',
    message: 'Révision enregistrée avec succès',
    response: { id: 'fictional', revisionId: 'fictional', status: 'info' },
  }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new globalThis.Response(JSON.stringify(payload), { status: 201 }))
  const result = await fixture(transport)({
    authorization: `Token ${publicToken}`,
    'idempotency-key': 'stable-key',
  })
  expect(result).toEqual({ status: 201, body: payload })
  const headers = new Headers(transport.mock.calls[0][1]?.headers)
  expect(headers.get('authorization')).toBe(`Token ${internalToken}`)
  expect(headers.get('idempotency-key')).toBe('stable-key')
  expect(transport.mock.calls[0][1]?.redirect).toBe('error')
})
it('rejects unauthenticated callers before contacting any microservice', async () => {
  const transport = vi.fn<typeof fetch>()
  expect((await fixture(transport)({})).status).toBe(401)
  expect(transport).not.toHaveBeenCalled()
})
it('sanitizes unavailable, malformed and oversized upstream responses without retries', async () => {
  for (const reply of [
    new globalThis.Response('sensitive', { status: 503 }),
    new globalThis.Response('private', { status: 201 }),
    new globalThis.Response('x'.repeat(131073), { status: 201 }),
  ]) {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(reply)
    const result = await fixture(transport)({ authorization: `Token ${publicToken}` })
    expect(result.status).toBe(500)
    expect(JSON.stringify(result.body)).not.toContain('sensitive')
    expect(transport).toHaveBeenCalledOnce()
  }
})
it('refuses arbitrary destinations and unsafe configuration', () => {
  for (const baseUrl of [
    'file:///tmp/fictional',
    'http://user:pass@127.0.0.1:1',
    'http://127.0.0.1:1/path',
  ])
    expect(() => createAlertProxy({ baseUrl, internalToken, clientTokens: [] })).toThrow()
})

it('keeps public reads anonymous while authenticating the internal call', async () => {
  const body = {
    date: now().toISOString(),
    status: 'success',
    message: 'unused',
    response: { communes: [], total: 0 },
    private: 'never-forwarded',
  }
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new globalThis.Response(JSON.stringify(body), { status: 200 }))
  const result = await fixture(transport, '/errors-summary')({})
  expect(result.status).toBe(200)
  expect(result.body).toEqual({
    date: now().toISOString(),
    status: 'success',
    message: 'Alertes récentes récupérées avec succès',
    response: { communes: [], total: 0 },
  })
  expect(new Headers(transport.mock.calls[0][1]?.headers).get('authorization')).toBe(
    `Token ${internalToken}`,
  )
  expect(String(transport.mock.calls[0][0])).toBe(
    'http://127.0.0.1:1/internal/alerts/errors-summary',
  )
})

it('does not expose malformed internal URLs in startup errors', () => {
  try {
    createAlertProxy({ baseUrl: 'http://[fictional-credential', internalToken, clientTokens: [] })
  } catch (error) {
    expect(String(error)).toBe('Error: Invalid report service URL')
    expect(JSON.stringify(error)).not.toContain('fictional-credential')
  }
})

it('refuses reuse of a public or another internal service credential', () => {
  expect(() =>
    createAlertProxy({
      baseUrl: 'http://127.0.0.1:1',
      internalToken: publicToken,
      clientTokens: [publicToken],
    }),
  ).toThrow('distinct')
  expect(() =>
    createAlertProxy({
      baseUrl: 'http://127.0.0.1:1',
      internalToken,
      clientTokens: [],
      otherInternalTokens: [internalToken],
    }),
  ).toThrow('distinct')
})
it('rebuilds account context and never forwards forged ownership headers', async () => {
  const { createHash } = await import('node:crypto')
  const transport = vi.fn<typeof fetch>().mockResolvedValue(
    new globalThis.Response(
      JSON.stringify({
        date: now().toISOString(),
        status: 'success',
        message: 'Abonnements récupérés avec succès',
        response: { subscriptions: [], total: 0 },
      }),
      { status: 200 },
    ),
  )
  const router = createAlertProxy({
    baseUrl: 'http://127.0.0.1:1',
    internalToken,
    clientTokens: [],
    accounts: [
      {
        id: 'owner-fixture',
        role: 'user',
        tokenSha256: createHash('sha256').update(publicToken).digest('hex'),
      },
    ],
    fetch: transport,
  })
  const layers = (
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
  const route = layers.find(
    (layer) => layer.route?.path === '/subscribers' && layer.route.methods.get,
  )?.route
  if (!route) throw new Error('Missing subscription route')
  const request = {
    params: {},
    query: {},
    get: (name: string) =>
      ({
        authorization: `Token ${publicToken}`,
        'x-ban-account-id': 'spoof',
        'x-ban-account-role': 'admin',
      })[name],
  } as unknown as Request
  const response = {
    locals: {},
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  } as unknown as Response
  const next = vi.fn()
  await route.stack[0].handle(request, response, next)
  expect(next).toHaveBeenCalledOnce()
  await route.stack.at(-1)?.handle(request, response, () => {})
  const headers = new Headers(transport.mock.calls[0][1]?.headers)
  expect(headers.get('x-ban-account-id')).toBe('owner-fixture')
  expect(headers.get('x-ban-account-role')).toBe('user')
  expect(headers.get('authorization')).toBe(`Token ${internalToken}`)
  // Le même compte ne figure pas dans l'allowlist des producteurs.
  const revisions = layers.find((layer) => layer.route?.path === '/revisions')?.route
  await revisions?.stack.at(-1)?.handle(request, response, () => {})
  expect(response.status).toHaveBeenLastCalledWith(401)
  expect(transport).toHaveBeenCalledOnce()
})
