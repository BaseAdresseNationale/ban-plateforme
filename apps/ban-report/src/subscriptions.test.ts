import { expect, it, vi } from 'vitest'

import { createSubscriptionStore } from './subscriptions.js'

const account = { id: 'fixture-owner', role: 'user' as const }
it('derives owner from a verified principal and never stores client email', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [{ id: 'fixture' }] }),
    destination = vi.fn().mockResolvedValue({})
  const store = createSubscriptionStore({ query, connect: vi.fn() }, destination)
  await store.create(account, {
    webhookUrl: 'https://fixture.example.test/hook',
    createdByEmail: 'ignored@example.test',
  })
  expect(query.mock.calls[0][1].at(-2)).toBe(account.id)
  expect(query.mock.calls[0][1].at(-1)).toBeNull()
  expect(destination).toHaveBeenCalledOnce()
  await expect(
    store.create(account, { webhookUrl: 'https://fixture.example.test', createdBy: 'another' }),
  ).rejects.toMatchObject({ status: 403 })
})
it('restricts queries atomically to the owner and permits explicit admin access', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] }),
    store = createSubscriptionStore({ query, connect: vi.fn() }, vi.fn())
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
  const query = vi.fn().mockResolvedValue({ rows: [] })
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) =>
      sql.startsWith('UPDATE') ? query(sql, params) : { rows: [] },
    ),
    release: vi.fn(),
  }
  const store = createSubscriptionStore({ query, connect: async () => client }, vi.fn())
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

it('rolls back deactivation on cancellation failure and never cancels another owner’s jobs', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] })
  const client = { query, release: vi.fn() }
  const store = createSubscriptionStore({ query, connect: async () => client }, vi.fn())
  const disable = () => store.patch(account, 'fixture-id', { isActive: false })
  expect(await disable()).toBeUndefined()
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([
    'BEGIN',
    expect.stringContaining('UPDATE ban.subscribers'),
    'COMMIT',
  ])
  query
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ id: 'fixture-id' }] })
    .mockRejectedValueOnce(new Error('cancellation failed'))
  await expect(disable()).rejects.toThrow('cancellation failed')
  expect(query).toHaveBeenNthCalledWith(6, expect.stringContaining('UPDATE ban_report.delivery'), [
    'fixture-id',
  ])
  expect(query).toHaveBeenLastCalledWith('ROLLBACK')
  expect(client.release).toHaveBeenCalledTimes(2)
})

it('filters by the exact session subject up to 255 characters without granting another owner access', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] })
  const store = createSubscriptionStore({ query, connect: vi.fn() }, vi.fn())
  const owner = 'équipe/+'.padEnd(255, 'x')
  const admin = { ...account, role: 'admin' as const }
  await store.list(admin, owner)
  expect(query.mock.calls[0][1]).toEqual([owner])
  await expect(store.list(account, owner)).rejects.toMatchObject({ status: 403 })
  for (const invalid of ['', `${owner}x`, 'a\0b', 'a\nb']) {
    await expect(store.list(admin, invalid)).rejects.toMatchObject({ status: 400 })
  }
  expect(query).toHaveBeenCalledOnce()
})
