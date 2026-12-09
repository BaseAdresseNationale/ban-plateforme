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
  postgres: vi.fn(),
  mongo: vi.fn(),
}))
vi.mock('@ban/config', () => ({
  env: {
    MONGO: { host: '127.0.0.1', port: 1, db: 'synthetic', username: '', password: '' },
    RABBIT: { host: '127.0.0.1', port: 1, user: 'synthetic', password: 'synthetic' },
  },
}))
vi.mock('@ban/api', () => ({
  getPrismaClient: () => ({}),
  pgPool: {},
  writeInPgDb: mocks.postgres,
  writeInMongoDb: mocks.mongo,
}))
vi.mock('@ban/tools', () => ({ logger: { info: vi.fn(), log: vi.fn(), error: vi.fn() } }))
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() {}
    db() {
      return { collection: () => ({}) }
    }
  },
}))
vi.mock('rascal', () => ({
  default: {
    BrokerAsPromised: { create: async () => ({ subscribe: async () => ({ on: mocks.on }) }) },
  },
}))
vi.mock('./reports/service.js', () => ({ startReportService: async () => ({ stop: vi.fn() }) }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balReady: 'input' },
}))

const row = {
  id_ban_commune: 'district',
  id_ban_toponyme: 'toponym',
  id_ban_adresse: 'address',
  voie_nom: 'Voie fictive',
  numero: '1',
  long: '2.5',
  lat: '48.5',
}
const content = { id: 'synthetic-bal', rows: [row] }

describe('writer message completion', () => {
  beforeEach(() => {
    vi.spyOn(process, 'once')
      .mockImplementationOnce(() => process)
      .mockImplementationOnce(() => process)
    vi.resetModules()
    mocks.on.mockReset()
    mocks.postgres.mockReset().mockResolvedValue(undefined)
    mocks.mongo.mockReset().mockResolvedValue(undefined)
  })
  async function listener() {
    try {
      await import('./index.js')
    } finally {
      vi.mocked(process.once).mockRestore()
    }
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return callback
  }
  it('acknowledges only after both writes succeed', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, content, ack)
    expect(mocks.postgres).toHaveBeenCalledOnce()
    expect(mocks.mongo).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })
  it('reports a PostgreSQL failure without acknowledging success or writing MongoDB', async () => {
    const handle = await listener()
    const error = new Error('Synthetic PostgreSQL failure')
    mocks.postgres.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await handle({}, content, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(new Error('BAL persistence requires retry'), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it('reports a MongoDB failure after PostgreSQL succeeds', async () => {
    const handle = await listener()
    const error = new Error('Synthetic MongoDB failure')
    mocks.mongo.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await handle({}, content, ack)
    expect(mocks.postgres).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith(new Error('BAL persistence requires retry'), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
  it('reports invalid labels before attempting persistence', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { ...content, rows: [{ ...row, voie_nom_bre: {} }] }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(new Error('BAL persistence requires retry'), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
    expect(mocks.postgres).not.toHaveBeenCalled()
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it.each([
    { numero: '0', postgresWrites: 1 },
    { numero: '12', postgresWrites: 1 },
    { numero: '99999', postgresWrites: 0 },
    { numero: '0x1869F', postgresWrites: 0 },
    { numero: ' \t+0X1869f', postgresWrites: 0 },
    { numero: '099999', postgresWrites: 0 },
    { numero: '99999suffix', postgresWrites: 0 },
    { numero: '0b11', postgresWrites: 1 },
  ])('preserves persistence selection for $numero', async ({ numero, postgresWrites }) => {
    const handle = await listener()
    const ack = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await handle({}, { ...content, rows: [{ ...row, commune_insee: '96001', numero }] }, ack)
      expect(mocks.postgres).toHaveBeenCalledTimes(postgresWrites)
      expect(mocks.mongo).toHaveBeenCalledOnce()
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    } finally {
      log.mockRestore()
    }
  })
})
