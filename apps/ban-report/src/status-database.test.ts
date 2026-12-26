import { expect, it, vi } from 'vitest'

import { createStatusDatabase } from './status-database.js'

it('bounds read-only statements locally and releases the shared connection', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] }),
    release = vi.fn()
  const database = { query, connect: vi.fn().mockResolvedValue({ query, release }) }
  await createStatusDatabase(database, new AbortController().signal).query('SELECT $1', [
    'fictional',
  ])
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([
    'BEGIN READ ONLY',
    "SET LOCAL statement_timeout = '3000ms'",
    "SET LOCAL lock_timeout = '1000ms'",
    'SELECT $1',
    'COMMIT',
  ])
  expect(query.mock.calls[3][1]).toEqual(['fictional'])
  expect(release).toHaveBeenCalledOnce()
})
it('rolls back failed reads and never leaks the connection', async () => {
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [] })
    .mockRejectedValueOnce(new Error('private SQL'))
  const release = vi.fn()
  const database = { query, connect: vi.fn().mockResolvedValue({ query, release }) }
  await expect(
    createStatusDatabase(database, new AbortController().signal).query('SELECT 1'),
  ).rejects.toThrow()
  expect(query).toHaveBeenLastCalledWith('ROLLBACK')
  expect(release).toHaveBeenCalledOnce()
})
it('does not query after the deadline and releases a connection obtained after cancellation', async () => {
  const controller = new AbortController(),
    query = vi.fn(),
    release = vi.fn()
  let finish: ((value: { query: typeof query; release: typeof release }) => void) | undefined
  const database = {
    query,
    connect: vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    ),
  }
  const pending = createStatusDatabase(database, controller.signal).query('SELECT 1')
  controller.abort()
  await expect(pending).rejects.toThrow('deadline')
  finish?.({ query, release })
  await Promise.resolve()
  expect(release).toHaveBeenCalledOnce()
  expect(query).not.toHaveBeenCalled()
  await expect(
    createStatusDatabase(database, controller.signal).query('SELECT 1'),
  ).rejects.toThrow()
  expect(database.connect).toHaveBeenCalledTimes(1)
})

it.each([
  'BEGIN READ ONLY',
  "SET LOCAL statement_timeout = '3000ms'",
  "SET LOCAL lock_timeout = '1000ms'",
  'SELECT 1',
  'COMMIT',
  'ROLLBACK',
])('destroys a connection stalled on %s at the deadline', async (stalled) => {
  const controller = new AbortController()
  let started!: () => void
  const reached = new Promise<void>((resolve) => {
    started = resolve
  })
  const query = vi.fn(async (sql: string) => {
    if (sql === stalled) {
      started()
      return new Promise<never>(() => {})
    }
    if (stalled === 'ROLLBACK' && sql === 'SELECT 1') throw new Error('query failed')
    return { rows: [] }
  })
  const release = vi.fn()
  const pending = createStatusDatabase(
    { connect: async () => ({ query, release }) },
    controller.signal,
  ).query('SELECT 1')
  await reached
  controller.abort()
  await expect(pending).rejects.toThrow('deadline')
  expect(release).toHaveBeenCalledExactlyOnceWith(true)
  expect(query.mock.calls.at(-1)?.[0]).toBe(stalled)
})
it('discards a connection if rollback fails', async () => {
  const controller = new AbortController()
  const query = vi.fn().mockRejectedValue(new Error('offline')),
    release = vi.fn()
  await expect(
    createStatusDatabase({ connect: async () => ({ query, release }) }, controller.signal).query(
      'SELECT 1',
    ),
  ).rejects.toThrow()
  expect(release).toHaveBeenCalledExactlyOnceWith(true)
})
