import { expect, it, vi } from 'vitest'

import * as published from './published-communes.js'
import { createStatusRuntime } from './status-runtime.js'

const database = { query: vi.fn(), connect: vi.fn() }
it('does not open a client when status dependencies are absent', async () => {
  const runtime = createStatusRuntime(undefined, database)
  await expect(runtime.read(['2A999'])).rejects.toThrow('unavailable')
  await runtime.close()
  expect(database.query).not.toHaveBeenCalled()
  expect(database.connect).not.toHaveBeenCalled()
})
it('creates Mongo lazily, closes idempotently and sanitizes configuration failures', async () => {
  const runtime = createStatusRuntime(
    { mongoUri: 'mongodb://127.0.0.1:1', mongoDb: 'lookup_test', depotUrl: 'http://depot.invalid' },
    database,
  )
  await Promise.all([runtime.close(), runtime.close()])
  expect(database.connect).not.toHaveBeenCalled()
  expect(() =>
    createStatusRuntime(
      {
        mongoUri: 'mongodb://[fictional-credential',
        mongoDb: 'test',
        depotUrl: 'http://depot.invalid',
      },
      database,
    ),
  ).toThrow('Invalid commune status configuration')
})

it('expires the complete composition and cancels Mongo without launching more SQL', async () => {
  vi.useFakeTimers()
  let signal: AbortSignal | undefined
  const reader = vi.fn().mockImplementation((_cogs, deadline) => {
    signal = deadline
    return new Promise(() => {})
  })
  const factory = vi.spyOn(published, 'createPublishedCommuneReader').mockReturnValue(reader)
  const connection = {
    query: vi.fn(),
    connect: vi.fn().mockImplementation(() => new Promise(() => {})),
  }
  const runtime = createStatusRuntime(
    { mongoUri: 'mongodb://127.0.0.1:1', mongoDb: 'lookup_test', depotUrl: 'http://depot.invalid' },
    connection,
  )
  try {
    const pending = runtime.read(['2A999'])
    const rejected = expect(pending).rejects.toThrow('deadline')
    await vi.advanceTimersByTimeAsync(15_000)
    await rejected
    expect(signal?.aborted).toBe(true)
    expect(connection.query).not.toHaveBeenCalled()
    expect(connection.connect).toHaveBeenCalledTimes(2)
  } finally {
    await runtime.close()
    factory.mockRestore()
    vi.useRealTimers()
  }
})

it('bounds anonymous reads before SQL acquisition, even while late connections remain queued', async () => {
  vi.useFakeTimers()
  const reader = vi
    .spyOn(published, 'createPublishedCommuneReader')
    .mockReturnValue(vi.fn().mockImplementation(() => new Promise(() => {})))
  const release = vi.fn(),
    query = vi.fn().mockRejectedValue(new Error('test failure'))
  const client = { query, release }
  let finish!: (connection: typeof client) => void
  const acquisition = new Promise<typeof client>((resolve) => {
    finish = resolve
  })
  const connection = { query: vi.fn(), connect: vi.fn(() => acquisition) }
  const runtime = createStatusRuntime(
    { mongoUri: 'mongodb://127.0.0.1:1', mongoDb: 'lookup_test', depotUrl: 'http://depot.invalid' },
    connection,
  )
  try {
    const pending = Promise.allSettled([runtime.read(['2A999']), runtime.read(['2A999'])])
    const refused = runtime.read(['2A999'])
    const rejected = expect(refused).rejects.toThrow('capacity')
    expect(connection.connect).toHaveBeenCalledTimes(4)
    await rejected
    await vi.advanceTimersByTimeAsync(15000)
    expect((await pending).map((r) => r.status)).toEqual(['rejected', 'rejected'])
    await expect(runtime.read(['2B999'])).rejects.toThrow('capacity')
    expect(connection.connect).toHaveBeenCalledTimes(4)
    finish(client)
    await vi.advanceTimersByTimeAsync(0)
    expect(query).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(4)
    await expect(runtime.read(['2B999'])).rejects.toThrow('test failure')
    expect(connection.connect).toHaveBeenCalledTimes(6)
  } finally {
    reader.mockRestore()
    await runtime.close()
    vi.useRealTimers()
  }
})
