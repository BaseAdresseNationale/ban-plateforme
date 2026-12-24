import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { pgPool } from '@ban/api'
import { env } from '@ban/config'
import { readMongoEnvironment } from '@ban/config/connection'
import { rabbitQueues } from '@ban/rabbitmq'
import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { logger } from '@ban/tools'

import { createAdministrativeProjectionConsumer } from './administrative-context.js'
import { createWriterConsumer } from './consumer.js'
import { registerAccepted } from './lookup/admission.js'
import { startLookupRelay } from './lookup/outbox.js'
import { startLookupWriter } from './lookup/worker.js'
import { createMongoPublication } from './mongoPublication.js'
import { persistBal } from './persistBal.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

export async function startWriter() {
  const { url: mongoUrl, db: mongoDbName } = readMongoEnvironment({
    MONGO_HOST: env.MONGO.host,
    MONGO_PORT: String(env.MONGO.port),
    MONGO_DB: env.MONGO.db,
    MONGO_USER: env.MONGO.username,
    MONGO_PASSWORD: env.MONGO.password,
    MONGO_URI: process.env.MONGO_URI,
  })
  const mongoClient = new MongoClient(mongoUrl)
  let stopBroker: (() => Promise<void>) | undefined
  let stopLookup: (() => Promise<void>) | undefined
  const controller = new AbortController()
  let starting: Promise<void> | undefined
  let stopRelay: (() => Promise<void>) | undefined
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      try {
        try {
          controller.abort()
          await starting
          await stopRelay?.()
        } finally {
          await stopBroker?.()
        }
      } finally {
        try {
          await stopLookup?.()
        } finally {
          await mongoClient.close()
        }
      }
    })())

  try {
    await mongoClient.connect()
    const mongoDb = mongoClient.db(mongoDbName)

    const publication = createMongoPublication(mongoDb)
    await publication.initialize()

    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    stopBroker = () => broker.shutdown()
    const lookupEnabled = process.env.LOOKUP_ENABLED === '1'
    const report = (event: string) => logger.error(`[writer] ${event}`)
    if (lookupEnabled) {
      // La clôture canonique conserve les demandes tant que Lookup ne peut pas les recevoir.
      const { signal } = controller
      starting = (async () => {
        for (let attempt = 0; !signal.aborted; attempt++) {
          try {
            stopLookup = await startLookupWriter({
              db: mongoDb,
              env: { ...process.env, RABBITMQ_VHOST: '/' },
              administrativeQueue: rabbitQueues.service('writer-administrative-context'),
            })
          } catch {
            if (signal.aborted) return
            if (attempt === 3) return report('lookup-startup-blocked')
            report('lookup-startup-deferred')
            await pause(30_000, undefined, { signal }).catch(() => {})
            continue
          }
          if (!signal.aborted)
            stopRelay = startLookupRelay(pgPool, broker, report, (bal) =>
              registerAccepted(mongoDb, bal),
            )
          return
        }
      })()
    } else {
      const administrativeCollection = mongoDb.collection<{ _id: string }>('administrativeContexts')
      const administrativeConsumer = createAdministrativeProjectionConsumer(
        {
          updateOne: (filter, update, options) =>
            administrativeCollection.updateOne(filter, update, options),
          findOne: (filter) =>
            administrativeCollection.findOne(filter, { projection: { lookupRefresh: 0 } }),
        },
        broker,
      )
      const administrativeSubscription = await broker.subscribe(
        subscriptions.administrativeContextUpdated,
      )
      administrativeSubscription.on('error', () =>
        logger.error('[writer] administrative subscription unavailable'),
      )
      administrativeSubscription.on('message', (message, content, ack) => {
        void administrativeConsumer(
          content,
          message.properties.headers?.['administrative-projection-attempts'],
          ack,
        ).catch(() => logger.error('[writer] administrative acknowledgement failed'))
      })
    }
    const subscription = await broker.subscribe(subscriptions.balReady)

    const consume = createWriterConsumer(
      pgPool,
      broker,
      async (message, progress) => {
        await persistBal(
          pgPool,
          message,
          async (objects, withIds) => {
            await publication.publish(progress.deposit, objects, withIds)
          },
          progress,
          lookupEnabled,
        )
        for (const code of new Set(message.rows.map((row) => row.commune_insee?.trim()))) {
          if (code)
            await publication.cleanup(code).catch(() => logger.error('[writer] cleanup-deferred'))
        }
      },
      { report },
    )
    subscription.on('message', (message, content, ack) => {
      return consume(content, message.properties.headers?.['writer-attempt'], ack).catch(() =>
        logger.error('[writer] acknowledgement-failed'),
      )
    })

    logger.log('[writer] En écoute sur bal.ready...')
    return stop
  } catch (error) {
    stopBroker ??= () => shutdownFailedBroker(error)
    await stop().catch(() => logger.error('[writer] startup-cleanup-failed'))
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const stop = await startWriter()
  const shutdown = () => {
    void stop().catch(() => {
      process.exitCode = 1
      logger.error('[writer] shutdown-failed')
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
