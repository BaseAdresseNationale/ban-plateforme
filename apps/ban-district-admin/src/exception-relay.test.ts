import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  exceptionPublication,
  exceptionRelayConfiguration,
  publishExceptionEvent,
  startExceptionRelay,
} from './exception-relay.js'

const environment = {
  PG_URL: 'postgresql://synthetic:synthetic@127.0.0.1:1/synthetic',
  RABBITMQ_HOST: '127.0.0.1',
  RABBITMQ_PORT: '1',
  RABBITMQ_USER: 'synthetic',
  RABBITMQ_PASSWORD: 'synthetic',
}
const event = {
  schemaVersion: 1 as const,
  eventId: '00000000-0000-4000-8000-000000000001',
  producer: 'ban-district-admin' as const,
  type: 'district.exception.added' as const,
  occurredAt: '2026-01-01T00:00:00.000Z',
  severity: 'info' as const,
  cog: '96001',
  message: 'Exception de transfert ajoutée',
}
afterEach(() => vi.useRealTimers())

describe('exception event broker runtime', () => {
  it('publishes persistently with mandatory routing and an isolated configurable exchange', () => {
    const config = exceptionRelayConfiguration({
      ...environment,
      BAN_REPORT_EXCHANGE: 'synthetic-report-test',
    })
    expect(config.vhosts['/'].publications[exceptionPublication]).toEqual({
      exchange: 'synthetic-report-test',
      routingKey: 'report.event.v1',
      confirm: true,
      options: { persistent: true, mandatory: true },
    })
    expect(() => exceptionRelayConfiguration({ ...environment, RABBITMQ_PORT: '0' })).toThrow()
  })

  it.each(['success', 'return'])(
    'handles a publication %s from the actual confirmation helper',
    async (outcome) => {
      const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
      session.on('newListener', (name) => {
        if (name === outcome) queueMicrotask(() => session.emit(outcome))
      })
      const broker = {
        config: {
          publications: {
            [exceptionPublication]: {
              confirm: true,
              options: { persistent: true, mandatory: true },
            },
          },
        },
        publish: vi.fn().mockResolvedValue(session),
      }
      if (outcome === 'success')
        await expect(publishExceptionEvent(broker, event)).resolves.toBeUndefined()
      else await expect(publishExceptionEvent(broker, event)).rejects.toThrow()
    },
  )

  it('times out a broker that never yields a publication session', async () => {
    vi.useFakeTimers()
    const broker = {
      config: {
        publications: {
          [exceptionPublication]: { confirm: true, options: { persistent: true, mandatory: true } },
        },
      },
      publish: vi.fn(() => new Promise<never>(() => {})),
    }
    const result = expect(publishExceptionEvent(broker, event)).rejects.toThrow('timeout')
    await vi.advanceTimersByTimeAsync(10_000)
    await result
  })

  it('validates configuration before obtaining a database', async () => {
    const loadDatabase = vi.fn()
    await expect(startExceptionRelay({}, { loadDatabase })).rejects.toThrow()
    expect(loadDatabase).not.toHaveBeenCalled()
  })

  it('closes owned connections once after an empty poll', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const end = vi.fn()
    const database = { query, connect: vi.fn().mockResolvedValue({ query, release: vi.fn() }), end }
    const shutdown = vi.fn()
    const broker = Object.assign(new EventEmitter(), { shutdown })
    const stop = await startExceptionRelay(environment, {
      loadDatabase: async () => database,
      createBroker: vi.fn().mockResolvedValue(broker),
      report: vi.fn(),
    })
    await stop()
    await stop()
    expect(shutdown).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
  })
})
