import { EventEmitter } from 'node:events'

import type { Pool } from 'pg'
import type rascal from 'rascal'
import { describe, expect, it, vi } from 'vitest'

import { startPostalWorker } from './worker.js'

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
  const pool = {
    options: { connectionString: env.PG_URL },
    end: vi.fn(async () => {}),
    query: vi.fn(),
  }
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

  it('refuses incomplete configuration before loading the pool', async () => {
    const test = fixture()
    await expect(startPostalWorker({ ...test, env: {} })).rejects.toThrow('database configuration')
    await expect(
      startPostalWorker({ ...test, env: { ...env, RABBITMQ_PORT: '0' } }),
    ).rejects.toThrow('broker port')
    expect(test.loadPool).not.toHaveBeenCalled()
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
