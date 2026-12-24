import { EventEmitter } from 'node:events'

import type { BrokerAsPromised } from 'rascal'
import { afterEach, expect, it, vi } from 'vitest'

import {
  BrokerUnavailable,
  brokerAvailable,
  publishRabbitMqMessage,
  startBroker,
} from './rabbitmq.broker.js'
import { rabbitmqConfig, rabbitmqConfigForAttempt } from './rabbitmq.config.js'

function fixture() {
  const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
  const broker = Object.assign(new EventEmitter(), {
    shutdown: vi.fn(async () => {}),
    config: { publications: rabbitmqConfig.vhosts['/'].publications },
    publish: vi.fn(async () => session),
  })
  return { broker, session, connect: vi.fn(async () => broker as unknown as BrokerAsPromised) }
}

afterEach(() => vi.useRealTimers())

it('releases failed Rascal instances and retries serially before yielding to Rascal recovery', async () => {
  vi.useFakeTimers()
  const { broker, connect } = fixture()
  const key = Symbol('partial')
  const shutdown = vi.fn()
  connect
    .mockRejectedValueOnce({ broker: key, [key]: { shutdown } })
    .mockRejectedValueOnce(new Error())
  const stop = await startBroker(connect)
  expect(shutdown).toHaveBeenCalledOnce()
  expect(brokerAvailable()).toBe(false)
  await expect(publishRabbitMqMessage('balUploaded', {})).rejects.toBeInstanceOf(BrokerUnavailable)
  await vi.advanceTimersByTimeAsync(2_999)
  expect(connect).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(brokerAvailable()).toBe(true)
  broker.emit('disconnect')
  expect(brokerAvailable()).toBe(false)
  await vi.advanceTimersByTimeAsync(100_000)
  expect(connect).toHaveBeenCalledTimes(3)
  broker.emit('vhost_initialised')
  expect(brokerAvailable()).toBe(true)
  broker.emit('blocked')
  expect(brokerAvailable()).toBe(false)
  broker.emit('unblocked')
  expect(brokerAvailable()).toBe(true)
  await stop()
  expect(broker.shutdown).toHaveBeenCalledOnce()
  broker.emit('vhost_initialised')
  expect(brokerAvailable()).toBe(false)
})

it('aborts only the failed transport before retrying an incomplete vhost declaration', async () => {
  vi.useFakeTimers()
  const signals: AbortSignal[] = []
  const { connect } = fixture()
  const stop = await startBroker(async (signal) => {
    const { socketOptions } = rabbitmqConfigForAttempt(signal).vhosts['/'].connection
    signals.push(socketOptions.signal)
    expect(socketOptions.timeout).toBe(3000)
    if (signals.length === 1) throw new Error('PRECONDITION_FAILED')
    return connect()
  })
  expect(signals[0].aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(signals[1]).not.toBe(signals[0])
  expect(signals[1].aborted).toBe(false)
  expect(brokerAvailable()).toBe(true)
  await stop()
})

it('allows degraded startup while the first AMQP handshake is still pending', async () => {
  vi.useFakeTimers()
  const { broker, connect } = fixture()
  connect.mockImplementationOnce(async () => {
    await new Promise((done) => setTimeout(done, 3_000))
    return broker as unknown as BrokerAsPromised
  })
  const startup = startBroker(connect)
  await vi.advanceTimersByTimeAsync(1_000)
  const stop = await startup
  expect(brokerAvailable()).toBe(false)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(brokerAvailable()).toBe(true)
  expect(connect).toHaveBeenCalledOnce()
  await stop()
  expect(broker.shutdown).toHaveBeenCalledOnce()
})

it('cancels the timer on stop and bounds the retry delay', async () => {
  vi.useFakeTimers()
  const { connect } = fixture()
  connect.mockRejectedValue(new Error())
  const stop = await startBroker(connect)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(connect).toHaveBeenCalledTimes(7)
  await stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for a late connection to shut it down without ever enabling publication', async () => {
  vi.useFakeTimers()
  const { broker, connect } = fixture()
  let resolve: ((broker: BrokerAsPromised) => void) | undefined
  const pending = new Promise<BrokerAsPromised>((done) => {
    resolve = done
  })
  connect.mockRejectedValueOnce(new Error()).mockReturnValueOnce(pending)
  const stop = await startBroker(connect)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(connect).toHaveBeenCalledTimes(2)
  const stopped = stop()
  resolve?.(broker as unknown as BrokerAsPromised)
  await stopped
  expect(brokerAvailable()).toBe(false)
  expect(broker.shutdown).toHaveBeenCalledOnce()
})

it.each(['return', 'error', 'timeout', 'success'])(
  'requires broker routing and confirmation on %s',
  async (event) => {
    vi.useFakeTimers()
    const { session, connect, broker } = fixture()
    const stop = await startBroker(connect)
    const published = publishRabbitMqMessage('balUploaded', {})
    const expected =
      event === 'success'
        ? expect(published).resolves.toBeUndefined()
        : expect(published).rejects.toThrow('RabbitMQ unavailable')
    await vi.advanceTimersByTimeAsync(0)
    expect(broker.publish).toHaveBeenCalledOnce()
    if (event === 'timeout') {
      session.emit('paused')
      await vi.advanceTimersByTimeAsync(15_000)
      expect(session.abort).toHaveBeenCalledOnce()
    } else {
      session.emit(event, new Error('private'))
      if (event === 'return') session.emit('success')
    }
    await expected
    await stop()
  },
)
