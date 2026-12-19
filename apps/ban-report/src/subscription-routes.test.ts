import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createSubscriptionRoutes } from './subscription-routes.js'
import type { SubscriptionStore } from './subscriptions.js'

it('requires verified internal context before parsing a subscription body', () => {
  const store = {} as SubscriptionStore
  const router = createSubscriptionRoutes(store)
  const stack = (
    router as unknown as { stack: { route: { stack: { handle: RequestHandler }[] } }[] }
  ).stack[0].route.stack
  const status = vi.fn().mockReturnThis(),
    json = vi.fn(),
    next = vi.fn()
  stack[0].handle(
    { get: () => undefined } as unknown as Request,
    { status, json } as unknown as Response,
    next,
  )
  expect(status).toHaveBeenCalledWith(401)
  expect(next).not.toHaveBeenCalled()
})
it('turns an unavailable or unauthorized subscription into a sanitized response', async () => {
  const get = vi.fn().mockResolvedValue(undefined),
    router = createSubscriptionRoutes({ get } as unknown as SubscriptionStore)
  const stack = (
    router as unknown as {
      stack: { route?: { path: string; stack: { handle: RequestHandler }[] } }[]
    }
  ).stack
  const handler = stack
    .find((layer) => layer.route?.path === '/subscription/:id')
    ?.route?.stack.at(-1)?.handle
  const state = { status: 0, body: undefined as unknown },
    response = {
      locals: { account: { id: 'fixture', role: 'user' } },
      status: (value: number) => {
        state.status = value
        return response
      },
      json: (body: unknown) => {
        state.body = body
        return response
      },
    }
  await handler?.(
    { params: { id: '00000000-0000-4000-8000-000000000001' } } as unknown as Request,
    response as unknown as Response,
    () => {},
  )
  expect(state.status).toBe(404)
  expect(state.body).toMatchObject({ response: {}, message: 'Abonnement non trouvé' })
})
