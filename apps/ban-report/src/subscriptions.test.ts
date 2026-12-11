import { expect, it, vi } from 'vitest'

import { createSubscriptionStore } from './subscriptions.js'

const account = { id: 'fixture-owner', role: 'user' as const }
it('derives owner from a verified principal and never stores client email', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [{ id: 'fixture' }] }),
    destination = vi.fn().mockResolvedValue({})
  const store = createSubscriptionStore({ query }, destination)
  await store.create(account, {
    webhookUrl: 'https://fixture.example.test/hook',
    createdByEmail: 'ignored@example.test',
  })
  expect(query.mock.calls[0][1].at(-1)).toBe(account.id)
  expect(query.mock.calls[0][0]).toContain('NULL')
  expect(destination).toHaveBeenCalledOnce()
  await expect(
    store.create(account, { webhookUrl: 'https://fixture.example.test', createdBy: 'another' }),
  ).rejects.toMatchObject({ status: 403 })
})
it('restricts queries atomically to the owner and permits explicit admin access', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] }),
    store = createSubscriptionStore({ query }, vi.fn())
  await store.get(account, 'fixture-id')
  expect(query.mock.calls[0][1]).toEqual(['fixture-id', false, account.id])
  expect(await store.remove(account, 'fixture-id')).toBe(false)
  await store.list(account)
  expect(query.mock.calls.at(-1)?.[1]).toEqual([account.id])
  await expect(store.list(account, 'another')).rejects.toMatchObject({ status: 403 })
  await store.list({ ...account, role: 'admin' })
  expect(query.mock.calls.at(-1)?.[1]).toEqual([null])
})
it('keeps owner and URL immutable even for admins, validates every mutable property', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] }),
    store = createSubscriptionStore({ query }, vi.fn())
  for (const body of [
    { createdBy: 'other' },
    { webhookUrl: 'https://other.example.test' },
    { isActive: 'yes' },
    { districtsToFollow: ['bad'] },
    { statusesToFollow: ['invalid'] },
    { subscriptionName: 'x'.repeat(256) },
    {},
  ]) {
    await expect(
      store.patch({ ...account, role: 'admin' }, 'fixture-id', body),
    ).rejects.toMatchObject({ status: 400 })
  }
  expect(query).not.toHaveBeenCalled()
  await store.patch(account, 'fixture-id', { isActive: false, statusesToFollow: ['info'] })
  expect(query.mock.calls[0][0]).toContain('"isActive"=$4')
  expect(query.mock.calls[0][1]).toEqual(['fixture-id', false, account.id, false, ['info']])
})
