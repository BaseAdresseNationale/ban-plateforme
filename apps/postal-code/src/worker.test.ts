import { EventEmitter } from 'node:events'

import type { Pool } from 'pg'
import type rascal from 'rascal'
import { describe, expect, it, vi } from 'vitest'

import { startPostalWorker, withPostalSnapshot } from './worker.js'

const env = {
  PG_URL: 'postgresql://fictional:fictional@127.0.0.1:1/postal_unit',
  RABBITMQ_HOST: '127.0.0.1',
  RABBITMQ_PORT: '1',
  RABBITMQ_USER: 'fictional',
  RABBITMQ_PASSWORD: 'fictional',
  RABBITMQ_VHOST: 'postal-unit',
}
const fixture = () => {
  const subscription = new EventEmitter()
  const broker = Object.assign(new EventEmitter(), {
    subscribe: vi.fn(async () => subscription),
    shutdown: vi.fn(async () => {}),
  })
  const pool = Object.assign(new EventEmitter(), {
    options: { connectionString: env.PG_URL },
    end: vi.fn(async () => {}),
    query: vi.fn(),
  })
  const createBroker = vi.fn(async () => broker) as unknown as typeof rascal.BrokerAsPromised.create
  const loadPool = vi.fn(async () => pool as unknown as Pool)
  const report = vi.fn()
  return { subscription, broker, pool, createBroker, loadPool, report }
}

describe('postal worker runtime', () => {
  it('starts on explicit configuration without an HTTP token and closes its pool/broker once', async () => {
    const test = fixture()
    const stop = await startPostalWorker({ env, ...test })
    expect(test.broker.subscribe).toHaveBeenCalledWith('postalEnrich')
    expect(test.loadPool).toHaveBeenCalledOnce()
    expect(test.pool.options).toMatchObject({
      connectionTimeoutMillis: 5000,
      query_timeout: 30_000,
    })
    test.broker.emit('error', new Error('private URI'))
    test.subscription.emit('error', new Error('private broker'))
    expect(test.report.mock.calls).toEqual([
      ['ready'],
      ['broker-unavailable'],
      ['subscription-unavailable'],
    ])
    await Promise.all([stop(), stop()])
    expect(test.broker.shutdown).toHaveBeenCalledOnce()
    expect(test.pool.end).toHaveBeenCalledOnce()
  })

  it.each(['localhost', '127.0.0.2', '::1'])('allows local AMQP on %s', async (host) => {
    const test = fixture()
    const stop = await startPostalWorker({ ...test, env: { ...env, RABBITMQ_HOST: host } })
    expect(test.createBroker).toHaveBeenCalledOnce()
    await stop()
  })

  it('only accepts the explicitly trusted Compose broker on its internal port', async () => {
    const test = fixture()
    const docker = {
      ...env,
      RABBITMQ_HOST: 'rabbitmq',
      RABBITMQ_PORT: '5672',
      POSTAL_CODE_DOCKER_AMQP: '1',
    }
    for (const override of [
      { POSTAL_CODE_DOCKER_AMQP: undefined },
      { POSTAL_CODE_DOCKER_AMQP: '0' },
      { RABBITMQ_HOST: 'rabbitmq.example.org' },
      { RABBITMQ_HOST: 'remote' },
      { RABBITMQ_PORT: '5673' },
    ]) {
      await expect(startPostalWorker({ ...test, env: { ...docker, ...override } })).rejects.toThrow(
        'AMQPS',
      )
    }
    expect(test.loadPool).not.toHaveBeenCalled()
    expect(test.createBroker).not.toHaveBeenCalled()
    const stop = await startPostalWorker({ ...test, env: docker })
    expect(test.broker.subscribe).toHaveBeenCalledWith('postalEnrich')
    await stop()
  })

  it.each([undefined, 'amqp'])(
    'refuses remote cleartext before connecting (%s)',
    async (protocol) => {
      const test = fixture()
      await expect(
        startPostalWorker({
          ...test,
          env: {
            ...env,
            RABBITMQ_HOST: '127.0.0.1.example.org',
            POSTAL_CODE_AMQP_PROTOCOL: protocol,
          },
        }),
      ).rejects.toThrow('AMQPS')
      expect(test.loadPool).not.toHaveBeenCalled()
      expect(test.createBroker).not.toHaveBeenCalled()
    },
  )

  it('passes AMQPS to Rascal and refuses an unknown protocol before loading the pool', async () => {
    const test = fixture()
    const stop = await startPostalWorker({
      ...test,
      env: {
        ...env,
        RABBITMQ_HOST: 'broker.example.org',
        POSTAL_CODE_DOCKER_AMQP: '1',
        POSTAL_CODE_AMQP_PROTOCOL: 'amqps',
        RABBITMQ_PORT: '5671',
      },
    })
    expect(test.createBroker).toHaveBeenCalledWith(
      expect.objectContaining({
        vhosts: expect.objectContaining({
          'postal-unit': expect.objectContaining({
            connection: expect.objectContaining({ protocol: 'amqps', port: 5671 }),
          }),
        }),
      }),
    )
    await stop()
    const invalid = fixture()
    await expect(
      startPostalWorker({ ...invalid, env: { ...env, POSTAL_CODE_AMQP_PROTOCOL: 'invalid' } }),
    ).rejects.toThrow('protocol')
    expect(invalid.loadPool).not.toHaveBeenCalled()
  })

  it('handles idle pool errors and removes the listener on shutdown', async () => {
    const test = fixture()
    const stop = await startPostalWorker({ env, ...test })
    test.pool.emit('error', new Error('private URI'))
    expect(test.report.mock.calls).toEqual([['ready'], ['idle-connection-lost']])
    await stop()
    expect(test.pool.listenerCount('error')).toBe(0)
  })

  it('refuses incomplete configuration before loading the pool', async () => {
    const test = fixture()
    await expect(startPostalWorker({ ...test, env: {} })).rejects.toThrow('database configuration')
    await expect(
      startPostalWorker({ ...test, env: { ...env, PG_URL: 'postgresql://127.0.0.1' } }),
    ).rejects.toThrow('database configuration')
    await expect(
      startPostalWorker({ ...test, env: { ...env, RABBITMQ_PORT: '0' } }),
    ).rejects.toThrow('broker port')
    expect(test.loadPool).not.toHaveBeenCalled()
  })

  it('rejects invalid tolerances before opening PostgreSQL or RabbitMQ', async () => {
    const test = fixture()
    await expect(
      startPostalWorker({ ...test, env: { ...env, POSTAL_CODE_TOLERANCE_METERS: '-1' } }),
    ).rejects.toThrow('POSTAL_CODE_TOLERANCE_METERS')
    expect(test.loadPool).not.toHaveBeenCalled()
    expect(test.createBroker).not.toHaveBeenCalled()
  })

  it('rejects a shared pool with a different destination', async () => {
    const test = fixture()
    test.pool.options.connectionString = 'postgresql://fictional:fictional@127.0.0.1:1/other_unit'
    await expect(startPostalWorker({ env, ...test })).rejects.toThrow('pool destination mismatch')
    expect(test.pool.end).toHaveBeenCalledOnce()
    expect(test.createBroker).not.toHaveBeenCalled()
  })

  it('closes broker and pool on subscription failure without exposing the underlying error', async () => {
    const test = fixture()
    test.broker.subscribe.mockRejectedValueOnce(new Error('private URI'))
    await expect(startPostalWorker({ env, ...test })).rejects.toThrow(
      'Postal worker startup failed',
    )
    expect(test.pool.end).toHaveBeenCalledOnce()
    expect(test.broker.shutdown).toHaveBeenCalledOnce()
  })

  it('closes a partially initialized Rascal broker on creation failure', async () => {
    const test = fixture()
    const key = Symbol('partial-broker')
    test.createBroker = vi.fn(async () => {
      throw { broker: key, [key]: test.broker }
    }) as unknown as typeof rascal.BrokerAsPromised.create
    await expect(startPostalWorker({ env, ...test })).rejects.toThrow(
      'Postal worker startup failed',
    )
    expect(test.pool.end).toHaveBeenCalledOnce()
    expect(test.broker.shutdown).toHaveBeenCalledOnce()
  })
})

describe('postal PostgreSQL connection while checked out', () => {
  const snapshot = () => {
    const client = Object.assign(new EventEmitter(), {
      query: vi.fn(async (_sql: string) => {}),
      release: vi.fn(),
    })
    const pool = { connect: async () => client } as unknown as Pool
    return { client, pool }
  }

  it('rejects on disconnect between queries without committing or leaking a listener', async () => {
    const { client, pool } = snapshot()
    const disconnected = new Error('connection lost')
    const result = withPostalSnapshot(pool, async () => {
      expect(client.listenerCount('error')).toBe(1)
      client.emit('error', disconnected)
      return 'invalidated'
    })
    await expect(result).rejects.toBe(disconnected)
    expect(client.query).not.toHaveBeenCalledWith('COMMIT')
    expect(client.release).toHaveBeenCalledExactlyOnceWith(true)
    expect(client.listenerCount('error')).toBe(0)
  })

  it('discards the client on a query timeout and releases healthy clients for reuse', async () => {
    for (const timeout of [true, false]) {
      const { client, pool } = snapshot()
      if (timeout) client.query.mockRejectedValueOnce(new Error('Query read timeout'))
      const read = vi.fn(async () => 'ok')
      const result = withPostalSnapshot(pool, read)
      if (timeout) {
        await expect(result).rejects.toThrow('Query read timeout')
        expect(read).not.toHaveBeenCalled()
      } else {
        await expect(result).resolves.toBe('ok')
        expect(client.query).toHaveBeenLastCalledWith('COMMIT')
      }
      expect(client.release).toHaveBeenCalledExactlyOnceWith(timeout)
      expect(client.listenerCount('error')).toBe(0)
    }
  })
})
