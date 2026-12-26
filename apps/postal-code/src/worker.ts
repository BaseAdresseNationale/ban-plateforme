import { isIPv4 } from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Pool, PoolClient } from 'pg'
import rascal from 'rascal'

import { postalTolerance } from './config.js'
import { createPostalConsumer } from './consumer.js'
import { enrichPostalRows, parsePostalMessage } from './enrichment.js'
import { createPostalLookup } from './lookup.js'
import { createPostalRabbitConfig, subscriptions } from './rabbitmq.config.js'
import { createPostalRepository } from './repository.js'

interface Runtime {
  env?: NodeJS.ProcessEnv
  loadPool?: () => Promise<Pool>
  createBroker?: typeof rascal.BrokerAsPromised.create
  report?: (event: string) => void
}

// Une seule vue des références pendant toute la BAL, libérée avant la publication AMQP.
export async function withPostalSnapshot<T>(pool: Pool, read: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect()
  // pg retire l'écouteur du pool pendant le prêt, y compris entre deux requêtes.
  let onError!: (error: Error) => void
  const lost = new Promise<never>((_, reject) => {
    onError = reject
  })
  client.on('error', onError)
  let discard = true
  try {
    await Promise.race([lost, client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')])
    const result = await Promise.race([lost, read(client)])
    await Promise.race([lost, client.query('COMMIT')])
    discard = false
    return result
  } finally {
    // Fermer la connexion en erreur annule la transaction sans masquer la panne initiale.
    client.off('error', onError)
    client.release(discard)
  }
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
      url.pathname.length < 2
    )
      throw new Error('Invalid PostgreSQL destination')
  } catch {
    throw new Error('Invalid postal worker database configuration')
  }
  const protocol = env.POSTAL_CODE_AMQP_PROTOCOL ?? 'amqp'
  if (protocol !== 'amqp' && protocol !== 'amqps')
    throw new Error('Invalid postal worker broker protocol')
  const hostname = required('RABBITMQ_HOST')
  const loopback =
    hostname.toLowerCase() === 'localhost' ||
    hostname === '::1' ||
    (isIPv4(hostname) && hostname.startsWith('127.'))
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid postal broker port')
  // Seul le lanceur du réseau privé autorise son courtier Compose sans TLS.
  const localBroker =
    env.POSTAL_CODE_DOCKER_AMQP === '1' && hostname === 'rabbitmq' && port === 5672
  if (protocol === 'amqp' && !loopback && !localBroker) {
    throw new Error('Postal worker requires AMQPS outside the trusted network')
  }
  const toleranceMeters = postalTolerance(env)
  const retryDelay = Number(env.POSTAL_CODE_RETRY_DELAY_MS ?? '30000')
  const config = createPostalRabbitConfig(
    {
      protocol,
      hostname,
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
  // pg applique ces délais à la création de chaque connexion physique.
  pool.options.connectionTimeoutMillis ||= 5000
  pool.options.query_timeout ||= 30_000
  const report = runtime.report ?? ((event: string) => console.info(`[postal-code] ${event}`))
  const idleError = () => report('idle-connection-lost')
  pool.on('error', idleError)
  const closePool = async () => {
    try {
      await pool.end()
    } finally {
      pool.off('error', idleError)
    }
  }
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(config)
    broker.on('error', () => report('broker-unavailable'))
    const consumer = createPostalConsumer(
      async (input) => {
        const message = parsePostalMessage(input)
        return withPostalSnapshot(pool, (client) =>
          enrichPostalRows(
            message,
            createPostalLookup(createPostalRepository(client, toleranceMeters)),
          ),
        )
      },
      broker,
      report,
    )
    const subscription = await broker.subscribe(subscriptions.enrich)
    subscription.on('error', () => report('subscription-unavailable'))
    subscription.on('invalid_content', (_error, message, ack) => {
      void consumer(message.content, 0, ack).catch(() => report('acknowledgement-failed'))
    })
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
          await closePool()
        }
      })())
  } catch (error) {
    try {
      if (broker) await broker.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await closePool()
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
