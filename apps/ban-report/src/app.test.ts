import type { Request, RequestHandler, Response } from 'express'
import { expect, it, vi } from 'vitest'

import { createReportApp } from './app.js'
import { EventConflict } from './event.js'

const token = 'fictional-internal-token-000000000000'
interface Layer {
  route?: { path: string; stack: { handle: RequestHandler }[] }
}
const handler = (app: ReturnType<typeof createReportApp>, path: string) => {
  const layers = (app.router as { stack: Layer[] }).stack
  const route = layers.find((layer) => layer.route?.path === path)?.route
  if (!route) throw new Error('Route missing')
  return route.stack.at(-1)?.handle as RequestHandler
}
function response() {
  const state = { status: 0, body: undefined as unknown }
  const res = {
    status: (status: number) => {
      state.status = status
      return res
    },
    json: (body: unknown) => {
      state.body = body
      return res
    },
  }
  return { state, res: res as unknown as Response }
}
it('preserves the legacy acceptance envelope and fixes producer server-side', async () => {
  const append = vi.fn().mockResolvedValue({ id: 'stored-fictional', duplicate: false })
  const app = createReportApp({ append }, token)
  const { state, res } = response()
  await handler(app, '/internal/alerts/revisions')(
    {
      body: {
        revisionId: 'revision-fictional',
        cog: '2A999',
        status: 'warning',
        producer: 'spoofed',
      },
      get: () => 'stable-key',
    } as unknown as Request,
    res,
    () => {},
  )
  expect(state.status).toBe(201)
  expect(state.body).toMatchObject({
    status: 'success',
    response: { id: 'stored-fictional', revisionId: 'revision-fictional', status: 'warning' },
  })
  expect(append.mock.calls[0][0]).toMatchObject({ producer: 'legacy-http', eventId: 'stable-key' })
})
it('reports storage failure and identity conflict without leaking internal errors', async () => {
  for (const [failure, status] of [
    [new Error('private SQL connection detail'), 500],
    [new EventConflict('private event body'), 409],
  ] as const) {
    const app = createReportApp({ append: vi.fn().mockRejectedValue(failure) }, token)
    const { state, res } = response()
    await handler(app, '/internal/alerts/revisions')(
      {
        body: { revisionId: 'revision-fictional', cog: '2A999', status: 'info' },
        get: () => undefined,
      } as unknown as Request,
      res,
      () => {},
    )
    expect(state.status).toBe(status)
    expect(JSON.stringify(state.body)).not.toContain('private')
  }
})
it('rejects invalid data without a persistence attempt', async () => {
  const append = vi.fn(),
    app = createReportApp({ append }, token)
  const { state, res } = response()
  await handler(app, '/internal/alerts/revisions')(
    { body: {}, get: () => undefined } as unknown as Request,
    res,
    () => {},
  )
  expect(state.status).toBe(400)
  expect(append).not.toHaveBeenCalled()
})

it('refuses reserved identities and invalid Unicode before storage', async () => {
  const append = vi.fn()
  const submit = handler(createReportApp({ append }, token), '/internal/events')
  const event = {
    schemaVersion: 1,
    eventId: 'fixture',
    producer: 'test',
    type: 'fixture',
    severity: 'info',
    occurredAt: '2026-01-01T00:00:00Z',
  }
  for (const patch of [{ producer: 'legacy-http' }, { message: '\udfff' }]) {
    const { state, res } = response()
    await submit({ body: { ...event, ...patch } } as Request, res, () => {})
    expect(state.status).toBe(400)
  }
  expect(append).not.toHaveBeenCalled()
})
