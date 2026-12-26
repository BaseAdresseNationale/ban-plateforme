import { expect, it, vi } from 'vitest'

import type { Delivery } from './deliveries.js'
import { createDeliveryStore, enqueueDeliveries, runDeliveryBatch } from './deliveries.js'

const event = {
  schemaVersion: 1 as const,
  eventId: 'fixture-event',
  producer: 'test',
  type: 'operation.changed',
  severity: 'info' as const,
  occurredAt: '2026-01-01T00:00:00Z',
}
const delivery: Delivery = {
  id: 'fixture',
  claimToken: 'claim-fixture',
  attempts: 1,
  webhookUrl: 'https://fixture.example.test',
  event,
}
it('matches active subscriptions by severity and optional commune without inventing one', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] })
  await enqueueDeliveries({ query, release: vi.fn() }, event, 'stored-fixture')
  expect(query.mock.calls[0][1]).toEqual(['stored-fixture', 'info', null])
  expect(query.mock.calls[0][0]).toContain('ON CONFLICT (event_id,subscription_id) DO NOTHING')
})
it('claims with locks and a fresh lease, guards completion with the claim token', async () => {
  const query = vi.fn().mockImplementation(async (sql: string) => ({
    rows: sql.includes('WITH candidate')
      ? [
          {
            id: 'fixture',
            claim_token: 'claim-fixture',
            attempts: 2,
            webhookUrl: delivery.webhookUrl,
            payload: event,
          },
        ]
      : [],
  }))
  const store = createDeliveryStore({ query })
  expect(await store.claim()).toMatchObject({ attempts: 2, event })
  expect(query.mock.calls[2][0]).toContain('SKIP LOCKED')
  await store.finish(delivery, { ok: false, reason: 'transport_failure' })
  expect(query.mock.calls.at(-1)?.[1]).toEqual([
    'fixture',
    'claim-fixture',
    'pending',
    'transport_failure',
    null,
    30,
    false,
  ])
  await store.finish(
    { ...delivery, attempts: 5 },
    { ok: false, reason: 'http_failure', status: 503 },
  )
  expect(query.mock.calls.at(-1)?.[1]).toEqual([
    'fixture',
    'claim-fixture',
    'failed',
    'http_failure',
    503,
    480,
    true,
  ])
  await store.finish(delivery, { ok: true, status: 204 })
  expect(query.mock.calls.at(-1)?.[1]?.[2]).toBe('delivered')
})
it('bounds work and persists a failure instead of reporting success when the sender throws', async () => {
  const claim = vi.fn().mockResolvedValueOnce(delivery).mockResolvedValue(undefined),
    finish = vi.fn()
  expect(
    await runDeliveryBatch({ claim, finish }, async () => {
      throw new Error('private fixture')
    }),
  ).toBe(1)
  expect(finish).toHaveBeenCalledWith(delivery, { ok: false, reason: 'transport_failure' })
  await expect(runDeliveryBatch({ claim, finish }, vi.fn(), -1)).rejects.toThrow('size')
})

it('finishes the current webhook without claiming another when stopping', async () => {
  const stop = new AbortController()
  const claim = vi.fn().mockResolvedValue(delivery)
  const finish = vi.fn()
  const send = vi.fn(async () => {
    stop.abort()
    await Promise.resolve()
    return { ok: true as const, status: 204 }
  })
  expect(await runDeliveryBatch({ claim, finish }, send, 20, stop.signal)).toBe(1)
  expect(finish).toHaveBeenCalledWith(delivery, { ok: true, status: 204 })
  expect(await runDeliveryBatch({ claim, finish }, send, 20, stop.signal)).toBe(0)
  expect(claim).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
})
