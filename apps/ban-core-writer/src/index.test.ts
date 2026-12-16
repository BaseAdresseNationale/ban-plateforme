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
  env: { MONGO: { host: '127.0.0.1', port: 1, db: 'synthetic', username: '', password: '' } },
}))
vi.mock('@ban/api', () => ({
  getPrismaClient: () => ({}),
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
}
const content = { id: 'synthetic-bal', rows: [row] }

describe('writer message completion', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.on.mockReset()
    mocks.postgres.mockReset().mockResolvedValue(undefined)
    mocks.mongo.mockReset().mockResolvedValue(undefined)
  })
  async function listener() {
    await import('./index.js')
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
    expect(ack).toHaveBeenCalledExactlyOnceWith(error)
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it('reports a MongoDB failure after PostgreSQL succeeds', async () => {
    const handle = await listener()
    const error = new Error('Synthetic MongoDB failure')
    mocks.mongo.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await handle({}, content, ack)
    expect(mocks.postgres).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith(error)
  })
  it('reports invalid labels before attempting persistence', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { ...content, rows: [{ ...row, voie_nom_bre: {} }] }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(TypeError))
    expect(mocks.postgres).not.toHaveBeenCalled()
    expect(mocks.mongo).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'toponym only', rows: [], addresses: 0 },
    { name: 'mixed BAL', rows: [row], addresses: 1 },
  ])('persists stable identifiers for a $name BAL', async ({ rows, addresses }) => {
    const handle = await listener()
    const ack = vi.fn()
    await handle(
      {},
      {
        ...content,
        rows: [
          ...rows,
          { ...row, id_ban_toponyme: 'empty-toponym', id_ban_adresse: undefined, numero: '99999' },
        ],
      },
      ack,
    )
    expect(mocks.postgres).toHaveBeenCalledOnce()
    const objects = mocks.postgres.mock.calls[0][1]
    expect(Object.keys(objects.districts)).toEqual(['district'])
    expect(Object.keys(objects.commonToponyms)).toContain('empty-toponym')
    expect(Object.keys(objects.addresses)).toHaveLength(addresses)
    if (addresses) expect(Object.keys(objects.addresses)).toEqual(['address'])
    expect(mocks.mongo).toHaveBeenCalledExactlyOnceWith(expect.anything(), objects, content.id)
    expect(mocks.postgres.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.mongo.mock.invocationCallOrder[0],
    )
    expect(mocks.mongo.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    { name: 'district', fields: { id_ban_commune: undefined, numero: '99999' } },
    { name: 'toponym', fields: { id_ban_toponyme: undefined, numero: '99999' } },
    { name: 'address', fields: { id_ban_adresse: undefined, numero: '1' } },
  ])('keeps the Mongo fallback when the $name identifier is missing', async ({ fields }) => {
    const handle = await listener()
    const ack = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await handle(
        {},
        {
          ...content,
          rows: [
            { ...row, commune_insee: '96001' },
            { ...row, commune_insee: '96001', ...fields },
          ],
        },
        ack,
      )
      expect(mocks.postgres).not.toHaveBeenCalled()
      expect(mocks.mongo).toHaveBeenCalledOnce()
      const objects = mocks.mongo.mock.calls[0][1]
      expect(Object.keys(objects.districts)).toEqual(['no-id-district--96001'])
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    } finally {
      log.mockRestore()
    }
  })
  it.each([
    { numero: '0', postgresWrites: 1, addresses: 1 },
    { numero: '12', postgresWrites: 1, addresses: 1 },
    { numero: '99999', postgresWrites: 1, addresses: 0 },
    { numero: '0x1869F', postgresWrites: 1, addresses: 0 },
    { numero: ' \t+0X1869f', postgresWrites: 1, addresses: 0 },
    { numero: '099999', postgresWrites: 1, addresses: 0 },
    { numero: '99999suffix', postgresWrites: 1, addresses: 0 },
    { numero: '0b11', postgresWrites: 1, addresses: 1 },
  ])('keeps number classification for $numero', async ({ numero, postgresWrites, addresses }) => {
    const handle = await listener()
    const ack = vi.fn()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await handle({}, { ...content, rows: [{ ...row, commune_insee: '96001', numero }] }, ack)
      expect(mocks.postgres).toHaveBeenCalledTimes(postgresWrites)
      expect(Object.keys(mocks.postgres.mock.calls[0][1].addresses)).toHaveLength(addresses)
      expect(mocks.mongo).toHaveBeenCalledOnce()
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    } finally {
      log.mockRestore()
    }
  })
})
