import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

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
  getPrismaClient: () => ({ $disconnect: vi.fn() }),
  writeInPgDb: mocks.postgres,
  writeInMongoDb: mocks.mongo,
}))
vi.mock('@ban/tools', () => ({ logger: { info: vi.fn(), log: vi.fn(), error: vi.fn() } }))
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() {}
    async close() {}
    db() {
      return { collection: () => ({}) }
    }
  },
}))
vi.mock('rascal', () => ({
  default: {
    BrokerAsPromised: {
      create: async () => ({
        on: vi.fn(),
        shutdown: vi.fn(),
        subscribe: async (name: string) => ({ on: name === 'input' ? mocks.on : vi.fn() }),
      }),
    },
  },
}))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balReady: 'input', administrativeContextUpdated: 'administrative' },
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
    const { startCanonicalWriter } = await import('./index.js')
    await startCanonicalWriter()
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return async (message: unknown, input: BalMessage, ack: (error?: Error) => void) => {
      callback(message, input, ack)
      await vi.waitFor(() => expect(ack).toHaveBeenCalledOnce())
    }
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
    expect(ack).toHaveBeenCalledExactlyOnceWith(
      new Error('Canonical BAN persistence requires retry'),
      { strategy: 'nack', requeue: true, defer: 5000 },
    )
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it('reports a MongoDB failure after PostgreSQL succeeds', async () => {
    const handle = await listener()
    const error = new Error('Synthetic MongoDB failure')
    mocks.mongo.mockRejectedValueOnce(error)
    const ack = vi.fn()
    await handle({}, content, ack)
    expect(mocks.postgres).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith(
      new Error('Canonical BAN persistence requires retry'),
      { strategy: 'nack', requeue: true, defer: 5000 },
    )
  })
  it('reports invalid labels before attempting persistence', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { ...content, rows: [{ ...row, voie_nom_bre: {} }] }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(
      new Error('Canonical BAN persistence requires retry'),
      { strategy: 'nack', requeue: true, defer: 5000 },
    )
    expect(mocks.postgres).not.toHaveBeenCalled()
    expect(mocks.mongo).not.toHaveBeenCalled()
  })
  it.each([
    { numero: '0', postgresWrites: 1 },
    { numero: '12', postgresWrites: 1 },
    { numero: '99999', postgresWrites: 1 },
    { numero: '0x1869F', postgresWrites: 1 },
    { numero: ' \t+0X1869f', postgresWrites: 1 },
    { numero: '099999', postgresWrites: 1 },
    { numero: '99999suffix', postgresWrites: 1 },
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

it('imports the canonical writer entrypoint without environment, pools or network startup', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `import net from 'node:net';net.Socket.prototype.connect=()=>{throw new Error('Unexpected connection')};net.Server.prototype.listen=()=>{throw new Error('Unexpected listener')};await import('./src/index.ts');console.log('IMPORT_OK')`,
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10_000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})
