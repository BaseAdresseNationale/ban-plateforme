import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { createAdministrativeConsumer } from './consumer.js'
import { validateDatabaseUrl } from './index.js'
import { InvalidPendingContext, createContextOutbox } from './outbox.js'
import { createAdministrativeRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'
import type { Database } from './repository.js'
import { createDistrictRepository } from './repository.js'

export interface AdministrativeWorkerRuntime {
  loadDatabase?: () => Promise<Database & { end(): Promise<void> }>
  createBroker?: typeof rascal.BrokerAsPromised.create
  report?: (event: string) => void
}

export async function startAdministrativeWorker(runtime: AdministrativeWorkerRuntime = {}) {
  validateDatabaseUrl(process.env.PG_URL)
  const required = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error('Missing administrative worker configuration')
    return value
  }
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid broker port')
  const protocol = process.env.DISTRICT_ADMIN_AMQP_PROTOCOL ?? 'amqp'
  if (protocol !== 'amqp' && protocol !== 'amqps') {
    throw new Error('Invalid administrative broker protocol')
  }
  const config = createAdministrativeRabbitConfig(
    {
      protocol,
      hostname: required('RABBITMQ_HOST'),
      port,
      user: required('RABBITMQ_USER'),
      password: required('RABBITMQ_PASSWORD'),
    },
    process.env.RABBITMQ_VHOST || '/',
  )
  const database = await (
    runtime.loadDatabase ?? (async () => (await import('@ban/prisma-client')).pool)
  )()
  const report = runtime.report ?? ((event: string) => console.info(`ban-district-admin: ${event}`))
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(config)
    broker.on('error', () => report('broker-unavailable'))
    const consumer = createAdministrativeConsumer(
      createDistrictRepository(database),
      broker,
      report,
    )
    const subscription = await broker.subscribe(subscriptions.enrich)
    subscription.on('error', () => report('subscription-unavailable'))
    subscription.on('message', (message, content, ack) => {
      void consumer(content, message.properties.headers?.['administrative-attempts'], ack).catch(
        () => report('acknowledgement-failed'),
      )
    })
    const activeBroker = broker
    const outbox = createContextOutbox(database)
    let pending: Promise<void> | undefined
    let stopped = false
    const relay = () => {
      if (pending || stopped) return
      pending = (async () => {
        // Borne le lot pour laisser les autres connexions travailler.
        for (let index = 0; index < 100 && !stopped; index++) {
          if (
            !(await outbox.deliverOne((update) =>
              publishConfirmed(activeBroker, publications.updated, update),
            ))
          )
            break
        }
      })()
        .catch((error) =>
          report(
            error instanceof InvalidPendingContext
              ? 'context-rejected'
              : 'context-delivery-pending',
          ),
        )
        .finally(() => {
          pending = undefined
        })
    }
    const timer = setInterval(relay, 1_000)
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
        )
          await partial.shutdown()
      }
    } finally {
      await database.end()
    }
    throw new Error('Administrative worker startup failed')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startAdministrativeWorker()
    .then((stop) => {
      const shutdown = () => {
        void stop().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('ban-district-admin: worker startup failed')
      process.exitCode = 1
    })
}
