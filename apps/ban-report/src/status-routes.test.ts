import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createStatusRoutes } from './status-routes.js'

function fixture(
  read = vi.fn().mockResolvedValue([{ cog: '2A999', status: 'warning', label: 'Aucune révision' }]),
) {
  const router = createStatusRoutes(read)
  const stack = (
    router as unknown as {
      stack: { route: { methods: Record<string, boolean>; stack: { handle: RequestHandler }[] } }[]
    }
  ).stack
  return async (method: string, query: unknown = '2A999', body?: unknown) => {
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
    const handler = stack.find((layer) => layer.route.methods[method])?.route.stack.at(-1)?.handle
    if (!handler) throw new Error('Route missing')
    await handler(
      { query: { cogs: query }, body } as unknown as Request,
      response as unknown as Response,
      () => {},
    )
    return result
  }
}
it('returns the same legacy envelope for both public input formats', async () => {
  const read = fixture()
  for (const result of [
    await read('get'),
    await read('post', undefined, { communes: [{ cog: '2A999' }] }),
  ]) {
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({
      status: 'success',
      message: 'Statuts BAL récupérés',
      response: { statuts: [{ cog: '2A999', label: 'Aucune révision' }] },
    })
  }
})
it('refuses missing input before reading and sanitizes dependency failures', async () => {
  const provider = vi.fn().mockRejectedValue(new Error('private SQL URI credentials'))
  const read = fixture(provider)
  expect((await read('get', [])).status).toBe(400)
  expect((await read('post', undefined, null)).status).toBe(400)
  expect(provider).not.toHaveBeenCalled()
  const result = await read('get')
  expect(result.status).toBe(500)
  expect(result.body).toMatchObject({ message: 'Erreur interne du serveur', response: {} })
  expect(JSON.stringify(result.body)).not.toContain('private')
})
