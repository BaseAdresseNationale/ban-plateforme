import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startAdministrativeWorker } from './worker.js'

const environment = {
  PG_URL: 'postgresql://synthetic:synthetic@127.0.0.1:1/synthetic',
  DISTRICT_ADMIN_AMQP_PROTOCOL: undefined,
  RABBITMQ_HOST: '127.0.0.1',
  RABBITMQ_PORT: '1',
  RABBITMQ_USER: 'synthetic',
  RABBITMQ_PASSWORD: 'synthetic',
}
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('administrative worker startup', () => {
  it('validates explicit configuration before loading the pool or starting any broker', async () => {
    vi.stubEnv('PG_URL', '')
    const loadDatabase = vi.fn()
    const createBroker = vi.fn()
    await expect(startAdministrativeWorker({ loadDatabase, createBroker })).rejects.toThrow()
    expect(loadDatabase).not.toHaveBeenCalled()
    expect(createBroker).not.toHaveBeenCalled()
  })

  it('subscribes, polls the outbox and closes owned clients once', async () => {
    for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value)
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const end = vi.fn()
    const database = { query, connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }), end }
    const subscription = new EventEmitter()
    const broker = Object.assign(new EventEmitter(), {
      config: {},
      publish: vi.fn(),
      subscribe: vi.fn().mockResolvedValue(subscription),
      shutdown: vi.fn(),
    })
    const createBroker = vi.fn().mockResolvedValue(broker)
    const stop = await startAdministrativeWorker({
      loadDatabase: async () => database,
      createBroker,
      report: vi.fn(),
    })
    await stop()
    await stop()
    expect(createBroker.mock.calls[0][0].vhosts['/'].connection.protocol).toBe('amqp')
    expect(query).toHaveBeenCalledWith('BEGIN')
    expect(broker.subscribe).toHaveBeenCalledWith('administrativeEnrich')
    expect(broker.shutdown).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
  })

  it('closes a partially initialized Rascal broker and the shared pool on startup failure', async () => {
    for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value)
    const shutdown = vi.fn()
    const end = vi.fn()
    const marker = Symbol('synthetic partial broker')
    const failure = Object.assign(new Error('Synthetic broker failure'), {
      broker: marker,
      [marker]: { shutdown },
    })
    const database = { query: vi.fn(), connect: vi.fn(), end }
    await expect(
      startAdministrativeWorker({
        loadDatabase: async () => database,
        createBroker: vi.fn().mockRejectedValue(failure),
      }),
    ).rejects.toThrow('Administrative worker startup failed')
    expect(shutdown).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
  })

  it.each([
    ['amqps', '5671'],
    ['amqp', '5672'],
  ])('honours the configured %s transport and port', async (protocol, port) => {
    for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value)
    vi.stubEnv('DISTRICT_ADMIN_AMQP_PROTOCOL', protocol)
    vi.stubEnv('RABBITMQ_PORT', port)
    const createBroker = vi.fn().mockRejectedValue(new Error('synthetic'))
    const database = { query: vi.fn(), connect: vi.fn(), end: vi.fn() }
    await expect(
      startAdministrativeWorker({ loadDatabase: async () => database, createBroker }),
    ).rejects.toThrow('Administrative worker startup failed')
    expect(createBroker.mock.calls[0][0].vhosts['/'].connection).toMatchObject({
      protocol,
      port: Number(port),
    })
  })

  it('rejects invalid protocols before loading the pool', async () => {
    for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value)
    vi.stubEnv('DISTRICT_ADMIN_AMQP_PROTOCOL', 'http')
    const loadDatabase = vi.fn()
    await expect(startAdministrativeWorker({ loadDatabase })).rejects.toThrow(/protocol/)
    expect(loadDatabase).not.toHaveBeenCalled()
  })
})
