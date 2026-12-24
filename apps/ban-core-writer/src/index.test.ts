import assert from 'node:assert/strict'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BalMessage } from '@ban/rabbitmq'

type Handler = (
  message: unknown,
  content: BalMessage,
  ack: (error?: Error) => void,
) => Promise<void>
const mocks = vi.hoisted(() => ({
  on: vi.fn<(event: string, handler: Handler) => void>(),
  persist: vi.fn(),
  mongo: vi.fn(),
  end: vi.fn(),
  cleanup: vi.fn(),
  connect: vi.fn(),
  close: vi.fn(),
  shutdown: vi.fn(),
  startLookup: vi.fn(),
  startRelay: vi.fn(),
  subscribe: vi.fn(),
}))
vi.mock('./lookup/worker.js', () => ({ startLookupWriter: mocks.startLookup }))
vi.mock('./lookup/outbox.js', () => ({ startLookupRelay: mocks.startRelay }))
vi.mock('@ban/config', () => ({
  env: { MONGO: { host: '127.0.0.1', port: 1, db: 'synthetic', username: '', password: '' } },
}))
vi.mock('@ban/api', () => ({ pgPool: {} }))
vi.mock('./consumer.js', () => ({
  createWriterConsumer:
    (
      _pool: unknown,
      _broker: unknown,
      process: (content: unknown, progress: unknown) => Promise<void>,
    ) =>
    async (content: unknown, _attempt: unknown, ack: (error?: Error) => void) => {
      try {
        await process(content, {})
        ack()
      } catch (error) {
        ack(error as Error)
      }
    },
}))
vi.mock('./deposit.js', () => ({
  parseWriterMessage: (content: unknown) => content,
  withDeposit: async (
    _pool: unknown,
    _message: unknown,
    run: (progress: unknown) => Promise<void>,
  ) => run({}),
}))
vi.mock('./persistBal.js', () => ({ persistBal: mocks.persist }))
vi.mock('./mongoPublication.js', () => ({
  createMongoPublication: () => ({
    initialize: async () => {},
    publish: mocks.mongo,
    cleanup: mocks.cleanup,
  }),
}))
vi.mock('@ban/tools', () => ({ logger: { info: vi.fn(), log: vi.fn(), error: vi.fn() } }))
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() {
      await mocks.connect()
    }
    close = mocks.close
    db() {
      return { collection: () => ({}) }
    }
    startSession() {
      return { endSession: mocks.end }
    }
  },
}))
vi.mock('rascal', () => ({
  default: {
    BrokerAsPromised: {
      create: async () => ({
        subscribe: mocks.subscribe,
        shutdown: mocks.shutdown,
      }),
    },
  },
}))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balReady: 'input', administrativeContextUpdated: 'administrative' },
}))

describe('writer message completion', () => {
  afterEach(() => vi.unstubAllEnvs())
  beforeEach(() => {
    vi.stubEnv('LOOKUP_ENABLED', '0')
    vi.resetModules()
    vi.clearAllMocks()
    mocks.subscribe.mockReset().mockImplementation(async (name: string) => ({
      on: name === 'input' ? mocks.on : vi.fn(),
    }))
    mocks.shutdown.mockReset().mockResolvedValue(undefined)
    mocks.close.mockReset().mockResolvedValue(undefined)
    mocks.startLookup.mockReset()
    mocks.persist.mockReset().mockImplementation(async (_pool, _message, publish) => {
      await publish({ districts: {}, commonToponyms: {}, addresses: {} }, true)
    })
    mocks.mongo.mockReset().mockResolvedValue(undefined)
    mocks.cleanup.mockReset().mockResolvedValue(0)
    mocks.connect.mockReset().mockResolvedValue(undefined)
  })
  it('closes the parent broker and Mongo if both subscriptions fail to start', async () => {
    vi.stubEnv('LOOKUP_ENABLED', '1')
    const failure = new Error('Lookup startup failed')
    mocks.startLookup.mockRejectedValueOnce(failure)
    mocks.subscribe.mockRejectedValueOnce(failure)
    mocks.shutdown.mockRejectedValueOnce(new Error('Shutdown failed'))
    const { startWriter } = await import('./index.js')
    await expect(startWriter()).rejects.toBe(failure)
    expect(mocks.shutdown).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.on).not.toHaveBeenCalled()
  })
  it('continues canonical consumption during Lookup startup and cancels pending recovery', async () => {
    vi.stubEnv('LOOKUP_ENABLED', '1')
    let fail!: (error: Error) => void
    mocks.startLookup.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    const { startWriter } = await import('./index.js')
    const stop = await startWriter()
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    fail(new Error('Lookup startup failed'))
    const ack = vi.fn()
    await callback({ properties: {} }, { id: 'preserved', rows: [] }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith()
    expect(mocks.persist.mock.calls[0][4]).toBe(true)
    expect(mocks.startRelay).not.toHaveBeenCalled()
    expect(mocks.shutdown).not.toHaveBeenCalled()
    await stop()
    expect(mocks.startLookup).toHaveBeenCalledOnce()
    expect(mocks.shutdown).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it('stops Lookup before closing shared Mongo when the parent subscription fails', async () => {
    vi.stubEnv('LOOKUP_ENABLED', '1')
    const stopLookup = vi.fn()
    mocks.startLookup.mockResolvedValueOnce(stopLookup)
    mocks.subscribe.mockRejectedValueOnce(new Error('Subscription failed'))
    const { startWriter } = await import('./index.js')
    await expect(startWriter()).rejects.toThrow('Subscription failed')
    expect(mocks.shutdown).toHaveBeenCalledOnce()
    expect(stopLookup).toHaveBeenCalledOnce()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(stopLookup).toHaveBeenCalledBefore(mocks.close)
  })
  it('closes Mongo after a failed connection and stops a running writer only once', async () => {
    mocks.connect.mockRejectedValueOnce(new Error('Connection failed'))
    const { startWriter } = await import('./index.js')
    await expect(startWriter()).rejects.toThrow('Connection failed')
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(mocks.shutdown).not.toHaveBeenCalled()
    const stop = await startWriter()
    await Promise.all([stop(), stop()])
    expect(mocks.close).toHaveBeenCalledTimes(2)
    expect(mocks.shutdown).toHaveBeenCalledOnce()
  })
  async function listener() {
    const { startWriter } = await import('./index.js')
    await startWriter()
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return callback
  }
  it('acknowledges only after PostgreSQL and MongoDB publication succeed', async () => {
    const ack = vi.fn()
    await (await listener())({ properties: {} }, { id: 'synthetic-bal', rows: [] }, ack)
    expect(mocks.persist).toHaveBeenCalledOnce()
    expect(mocks.mongo).toHaveBeenCalledOnce()
    expect(mocks.mongo.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
    expect(ack).toHaveBeenCalledExactlyOnceWith()
    expect(mocks.end).not.toHaveBeenCalled()
    expect(mocks.startRelay).not.toHaveBeenCalled()
  })
  it('enables durable handoff and drains the independent relay before broker shutdown', async () => {
    vi.stubEnv('LOOKUP_ENABLED', '1')
    const drain = vi.fn()
    mocks.startRelay.mockReturnValueOnce(drain)
    const { startWriter } = await import('./index.js')
    const stop = await startWriter()
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    await callback({ properties: {} }, { id: 'handoff', rows: [] }, vi.fn())
    expect(mocks.persist.mock.calls[0][4]).toBe(true)
    await stop()
    expect(drain).toHaveBeenCalledBefore(mocks.shutdown)
  })
  it('reports a PostgreSQL failure without acknowledging success or writing MongoDB', async () => {
    const error = new Error('Synthetic PostgreSQL failure')
    mocks.persist.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await (await listener())({ properties: {} }, { id: 'synthetic-bal', rows: [] }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(error)
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it('reports a MongoDB failure after PostgreSQL succeeds and keeps publication failure visible without opening a session', async () => {
    const error = new Error('Synthetic MongoDB failure')
    mocks.mongo.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await (await listener())({ properties: {} }, { id: 'synthetic-bal', rows: [] }, ack)
    expect(mocks.persist).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith(error)
    expect(mocks.end).not.toHaveBeenCalled()
  })
  it('does not connect or subscribe when its module is imported', async () => {
    await import('./index.js')
    expect(mocks.connect).not.toHaveBeenCalled()
    expect(mocks.on).not.toHaveBeenCalled()
  })
  it('acknowledges a completed publication even when obsolete-version cleanup fails', async () => {
    mocks.cleanup.mockRejectedValueOnce(new Error('Synthetic cleanup outage'))
    const ack = vi.fn()
    await (await listener())(
      { properties: {} },
      { id: 'synthetic-cleanup', rows: [{ commune_insee: '96001' }] },
      ack,
    )
    expect(mocks.mongo).toHaveBeenCalledOnce()
    expect(mocks.cleanup).toHaveBeenCalledWith('96001')
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })
})
