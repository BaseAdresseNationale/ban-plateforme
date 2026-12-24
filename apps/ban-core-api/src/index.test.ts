import { spawnSync } from 'node:child_process'

import { MongoClient } from 'mongodb'
import { afterEach, expect, it, vi } from 'vitest'

import { startCoreApi } from './index.js'

const { create, end, shutdown } = vi.hoisted(() => ({
  create: vi.fn(),
  end: vi.fn(),
  shutdown: vi.fn(),
}))
vi.mock('@ban/api', () => ({ pgPool: { end, options: {}, on: vi.fn() } }))
vi.mock('./routes/data/index.js', () => ({ default: vi.fn() }))
vi.mock('./routes/reports/index.js', () => ({ default: vi.fn() }))
vi.mock('./rabbitmq.config.js', () => ({ rabbitmqConfigForAttempt: () => ({}), publications: {} }))
vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create } } }))

const env = { MONGO_URI: 'mongodb://127.0.0.1:1', MONGO_DB: 'isolated_test' }
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('closes the Mongo client when selecting a database fails before connection', async () => {
  const connect = vi.spyOn(MongoClient.prototype, 'connect').mockReturnThis()
  vi.spyOn(MongoClient.prototype, 'db').mockImplementation(() => {
    throw new Error('synthetic database selection error')
  })
  const close = vi.spyOn(MongoClient.prototype, 'close').mockResolvedValue()
  await expect(startCoreApi({ env })).rejects.toThrow('API startup failed')
  expect(close).toHaveBeenCalledOnce()
  expect(connect).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it.each(['upload', 'broker'])('releases all clients on %s startup failure', async (step) => {
  const report = vi.fn()
  const close = vi.fn()
  const db = new MongoClient(env.MONGO_URI).db(env.MONGO_DB)
  const broker = { on: vi.fn(), shutdown }
  const key = Symbol('partial')
  if (step === 'broker') create.mockRejectedValueOnce({ broker: key, [key]: broker })
  else create.mockResolvedValueOnce(broker)
  await expect(
    startCoreApi({
      env,
      report,
      uploadDirectory: `${import.meta.filename}/uploads`,
      connectMongo: async () => ({ db, close }),
    }),
  ).rejects.toThrow('API startup failed')
  expect(shutdown).toHaveBeenCalledOnce()
  expect(end).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(report).not.toHaveBeenCalled()
})

it('imports API entry, app and lookup modules without environment, database connections or listener', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `
    import net from 'node:net'
    net.Server.prototype.listen = () => { throw new Error('Unexpected listen') }
    net.Socket.prototype.connect = () => { throw new Error('Unexpected connect') }
    for (const file of ['index','app','config','lookup/routes','lookup/repository','lookup/payload']) await import('./src/' + file + '.ts')
    console.log('IMPORT_OK')
  `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})
