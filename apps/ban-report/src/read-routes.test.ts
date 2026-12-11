import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createReadRoutes } from './read-routes.js'
import type { ReportReader } from './reads.js'

function fixture(reader: ReportReader) {
  const router = createReadRoutes(reader)
  const stack = (
    router as unknown as {
      stack: { route?: { path: string; stack: { handle: RequestHandler }[] } }[]
    }
  ).stack
  return async (path: string, query: Record<string, unknown> = {}, cog = '2A999') => {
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
    const handler = stack.find((layer) => layer.route?.path === path)?.route?.stack.at(-1)?.handle
    if (!handler) throw new Error('Route missing')
    await handler(
      { params: { cog }, query } as unknown as Request,
      response as unknown as Response,
      () => {},
    )
    return result
  }
}
const reader = () => ({
  commune: vi.fn().mockResolvedValue(null),
  errors: vi.fn().mockResolvedValue([]),
  warnings: vi.fn().mockResolvedValue([]),
})
it('preserves unknown commune 404 and the empty summary envelope', async () => {
  const read = fixture(reader())
  expect((await read('/communes/:cog/status')).status).toBe(404)
  expect((await read('/errors-summary')).body).toMatchObject({
    status: 'success',
    response: { communes: [], total: 0 },
  })
})
it('refuses invalid communes and oversized limits before querying', async () => {
  const repository = reader(),
    read = fixture(repository)
  expect((await read('/communes/:cog/status', {}, '96001')).status).toBe(400)
  expect((await read('/communes/:cog/status', { limit: '101' })).status).toBe(400)
  expect((await read('/errors-summary', { limit: '-1' })).status).toBe(400)
  expect(repository.commune).not.toHaveBeenCalled()
  expect(repository.errors).not.toHaveBeenCalled()
})
it('sanitizes SQL failures', async () => {
  const repository = reader()
  repository.warnings.mockRejectedValue(new Error('private SQL connection detail'))
  const result = await fixture(repository)('/warnings-summary')
  expect(result.status).toBe(500)
  expect(result.body).toMatchObject({ message: 'Erreur interne du serveur', response: {} })
  expect(JSON.stringify(result.body)).not.toContain('private')
})
