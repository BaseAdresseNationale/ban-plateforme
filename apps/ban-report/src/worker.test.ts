import { EventEmitter } from 'node:events'

import rascal from 'rascal'
import { expect, it, vi } from 'vitest'

import { startReportWorker } from './worker.js'

vi.mock('@ban/prisma-client', () => {
  throw new Error('Database must not load during import')
})
it('imports the worker without connecting and rejects incomplete runtime configuration', async () => {
  vi.stubEnv('PG_URL', '')
  vi.stubEnv('BAN_REPORT_INTERNAL_TOKEN', undefined)
  vi.stubEnv('RABBITMQ_PORT', undefined)
  try {
    await expect(startReportWorker()).rejects.toThrow('database configuration')
    vi.stubEnv('PG_URL', 'postgres://localhost:1/test')
    await expect(startReportWorker()).rejects.toThrow('broker configuration')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('handles idle pool errors without exposing credentials and closes on startup failure', async () => {
  const pool = Object.assign(new EventEmitter(), { end: vi.fn() })
  vi.doMock('@ban/prisma-client', () => ({ pool }))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('PG_URL', 'postgresql://127.0.0.1:1/test')
  vi.stubEnv('BAN_REPORT_INTERNAL_TOKEN', 'fictional-internal-token-000000000000')
  try {
    vi.stubEnv('RABBITMQ_HOST', '127.0.0.1')
    vi.stubEnv('RABBITMQ_PORT', '1')
    vi.stubEnv('RABBITMQ_USER', 'test')
    vi.stubEnv('RABBITMQ_PASSWORD', 'test')
    const key = Symbol('broker')
    const shutdown = vi.fn()
    const failure = Object.assign(new Error('broker offline'), { broker: key, [key]: { shutdown } })
    vi.stubEnv('RABBITMQ_HOST', 'broker.example.test')
    const create = vi.spyOn(rascal.BrokerAsPromised, 'create').mockRejectedValue(failure)
    await expect(startReportWorker()).rejects.toThrow('broker offline')

    expect(shutdown).toHaveBeenCalledOnce()
    expect(create.mock.calls[0][0]).toMatchObject({
      vhosts: { '/': { connection: { protocol: 'amqps' } } },
    })
    expect(pool.end).toHaveBeenCalledOnce()
    expect(pool.emit('error', new Error('private-details'))).toBe(true)
    expect(log.mock.calls).toEqual([['ban-report: database connection lost']])
  } finally {
    vi.doUnmock('@ban/prisma-client')
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
})
