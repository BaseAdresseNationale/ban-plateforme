import assert from 'node:assert/strict'

import { beforeEach, describe, expect, it, vi } from 'vitest'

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
  startReports: vi.fn(async () => ({ stop: vi.fn() })),
}))
vi.mock('@ban/config', () => ({
  env: {
    MONGO: { host: '127.0.0.1', port: 1, db: 'synthetic', username: '', password: '' },
    RABBIT: { host: '127.0.0.1', port: 1, user: 'synthetic', password: 'synthetic' },
  },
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
    BrokerAsPromised: { create: async () => ({ subscribe: async () => ({ on: mocks.on }) }) },
  },
}))
vi.mock('./reports/service.js', () => ({ startReportService: mocks.startReports }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balReady: 'input' },
}))

describe('writer message completion', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.persist.mockReset().mockImplementation(async (_pool, _message, publish) => {
      await publish({ districts: {}, commonToponyms: {}, addresses: {} }, true)
    })
    mocks.mongo.mockReset().mockResolvedValue(undefined)
    mocks.cleanup.mockReset().mockResolvedValue(0)
    mocks.connect.mockReset().mockResolvedValue(undefined)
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
    expect(mocks.startReports).toHaveBeenCalledOnce()
    expect(mocks.persist).toHaveBeenCalledOnce()
    expect(mocks.mongo).toHaveBeenCalledOnce()
    expect(mocks.mongo.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
    expect(ack).toHaveBeenCalledExactlyOnceWith()
    expect(mocks.end).not.toHaveBeenCalled()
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
    expect(mocks.startReports).not.toHaveBeenCalled()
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
