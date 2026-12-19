import path from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Pool } from 'pg'
import rascal from 'rascal'

import { createPostalConsumer } from './consumer.js'
import { createPostalEnricher } from './enrichment.js'
import { createPostalLookup } from './lookup.js'
import { createPostalRabbitConfig, subscriptions } from './rabbitmq.config.js'
import { createPostalRepository } from './repository.js'

interface Runtime {
  env?: NodeJS.ProcessEnv
  loadPool?: () => Promise<Pool>
  createBroker?: typeof rascal.BrokerAsPromised.create
  report?: (event: string) => void
}

export async function startPostalWorker(runtime: Runtime = {}) {
  const env = runtime.env ?? process.env
  const required = (name: string) => {
    const value = env[name]
    if (!value) throw new Error('Missing postal worker configuration')
    return value
  }
  try {
    const url = new URL(required('PG_URL'))
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      url.pathname === '/'
    )
      throw new Error('Invalid PostgreSQL destination')
  } catch {
    throw new Error('Invalid postal worker database configuration')
  }
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid postal worker broker port')
  const retryDelay = Number(env.POSTAL_CODE_RETRY_DELAY_MS ?? '30000')
  const config = createPostalRabbitConfig(
    {
      protocol: 'amqp',
      hostname: required('RABBITMQ_HOST'),
      port,
      user: required('RABBITMQ_USER'),
      password: required('RABBITMQ_PASSWORD'),
    },
    env.RABBITMQ_VHOST || '/',
    undefined,
    retryDelay,
  )
  const pool = await (runtime.loadPool ?? (async () => (await import('@ban/prisma-client')).pool))()
  if (pool.options.connectionString !== required('PG_URL')) {
    await pool.end()
    throw new Error('Postal worker pool destination mismatch')
  }
  const report = runtime.report ?? ((event: string) => console.info(`[postal-code] ${event}`))
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(config)
    broker.on('error', () => report('broker-unavailable'))
    const consumer = createPostalConsumer(
      createPostalEnricher(createPostalLookup(createPostalRepository(pool))),
      broker,
      report,
    )
    const subscription = await broker.subscribe(subscriptions.enrich)
    subscription.on('error', () => report('subscription-unavailable'))
    subscription.on('message', (message, content, ack) => {
      void consumer(content, message.properties.headers?.['postal-code-attempts'], ack).catch(() =>
        report('acknowledgement-failed'),
      )
    })
    report('ready')
    const active = broker
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        try {
          await active.shutdown()
        } finally {
          await pool.end()
        }
      })())
  } catch (error) {
    try {
      if (broker) await broker.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await pool.end()
    }
    throw new Error('Postal worker startup failed')
  }
}

// Rascal exposes a partially initialized broker under a symbol on startup failure.
async function shutdownFailedBroker(error: unknown) {
  if (
    !error ||
    typeof error !== 'object' ||
    !('broker' in error) ||
    typeof error.broker !== 'symbol'
  )
    return
  const partial = (error as Record<symbol, unknown>)[error.broker]
  if (
    partial &&
    typeof partial === 'object' &&
    'shutdown' in partial &&
    typeof partial.shutdown === 'function'
  )
    await partial.shutdown()
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startPostalWorker()
    .then((stop) => {
      const shutdown = () => {
        void stop().catch(() => {
          console.error('[postal-code] Worker shutdown failed')
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('[postal-code] Worker startup failed')
      process.exitCode = 1
    })
}
