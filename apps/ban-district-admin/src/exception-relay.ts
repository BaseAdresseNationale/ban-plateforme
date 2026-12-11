import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import type { ConfirmedPublishBroker, RabbitMqBrokerConfig } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { createExceptionDelivery } from './exception-delivery.js'
import type { ExceptionEvent } from './exception-events.js'
import { validateDatabaseUrl } from './index.js'
import type { Database } from './repository.js'

export const exceptionPublication = 'exceptionNotification'

export function exceptionRelayConfiguration(environment: Record<string, string | undefined>) {
  const required = (name: string) => {
    const value = environment[name]
    if (!value) throw new Error('Missing notification relay configuration')
    return value
  }
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid broker port')
  const exchange = environment.BAN_REPORT_EXCHANGE ?? 'ban.report.events'
  if (!/^[\w.-]{1,128}$/.test(exchange)) throw new Error('Invalid notification exchange')
  return {
    vhosts: {
      [environment.RABBITMQ_VHOST ?? '/']: {
        connection: {
          protocol: 'amqp',
          hostname: required('RABBITMQ_HOST'),
          port,
          user: required('RABBITMQ_USER'),
          password: required('RABBITMQ_PASSWORD'),
        },
        exchanges: { [exchange]: { assert: true, type: 'topic', options: { durable: true } } },
        publications: {
          [exceptionPublication]: {
            exchange,
            routingKey: 'report.event.v1',
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
        },
      },
    },
  } satisfies RabbitMqBrokerConfig
}

export async function publishExceptionEvent(broker: ConfirmedPublishBroker, event: ExceptionEvent) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      publishConfirmed(broker, exceptionPublication, event, {}, 5000),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Notification confirmation timeout')), 10_000)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface ExceptionRelayRuntime {
  loadDatabase?: () => Promise<
    Database & {
      end(): Promise<void>
      options?: { connectionTimeoutMillis?: number; query_timeout?: number }
    }
  >
  createBroker?: typeof rascal.BrokerAsPromised.create
  report?: (event: string) => void
}

export async function startExceptionRelay(
  environment: Record<string, string | undefined> = process.env,
  runtime: ExceptionRelayRuntime = {},
) {
  validateDatabaseUrl(environment.PG_URL)
  const configuration = exceptionRelayConfiguration(environment)
  const database = await (
    runtime.loadDatabase ?? (async () => (await import('@ban/prisma-client')).pool)
  )()
  if (database.options) {
    database.options.connectionTimeoutMillis ??= 5000
    database.options.query_timeout ??= 10_000
  }
  const report =
    runtime.report ?? ((event: string) => console.info(`district-admin notifications: ${event}`))
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(configuration)
    broker.on('error', () => report('broker-unavailable'))
    const activeBroker = broker
    const delivery = createExceptionDelivery(database)
    let pending: Promise<void> | undefined
    let stopped = false
    const relay = () => {
      if (pending || stopped) return
      pending = (async () => {
        for (let count = 0; count < 100 && !stopped; count++) {
          if (!(await delivery.deliverOne((event) => publishExceptionEvent(activeBroker, event))))
            break
        }
      })()
        .catch(() => report('notification-pending'))
        .finally(() => {
          pending = undefined
        })
    }
    const timer = setInterval(relay, 1000)
    relay()
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        stopped = true
        clearInterval(timer)
        await pending
        try {
          await activeBroker.shutdown()
        } finally {
          await database.end()
        }
      })())
  } catch (error) {
    try {
      if (broker) await broker.shutdown()
      else if (
        error &&
        typeof error === 'object' &&
        'broker' in error &&
        typeof error.broker === 'symbol'
      ) {
        const partial = (error as Record<symbol, unknown>)[error.broker]
        if (
          partial &&
          typeof partial === 'object' &&
          'shutdown' in partial &&
          typeof partial.shutdown === 'function'
        ) {
          await partial.shutdown()
        }
      }
    } finally {
      await database.end()
    }
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void startExceptionRelay()
    .then((close) => {
      console.info('district-admin notifications: ready')
      const stop = () => {
        void close().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    .catch(() => {
      console.error('district-admin notifications: startup failed')
      process.exitCode = 1
    })
}
