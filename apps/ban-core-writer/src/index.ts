import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { pgPool } from '@ban/api'
import { env } from '@ban/config'
import { publishConfirmed, rabbitQueues } from '@ban/rabbitmq'
import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { logger } from '@ban/tools'

import { createAdministrativeProjectionConsumer } from './administrative-context.js'
import { createWriterConsumer } from './consumer.js'
import { acceptedLookupMessage } from './lookup/accepted.js'
import { startLookupWriter } from './lookup/worker.js'
import { createMongoPublication } from './mongoPublication.js'
import { persistBal } from './persistBal.js'
import { publications } from './publications.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const mongoUrl =
  process.env.MONGO_URI ||
  (env.MONGO.username && env.MONGO.password
    ? `mongodb+srv://${env.MONGO.username}:${env.MONGO.password}@${env.MONGO.host}?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
    : `mongodb://${env.MONGO.host}:${env.MONGO.port}`)
const mongoDbName = env.MONGO.db

export async function startWriter() {
  const mongoClient = new MongoClient(mongoUrl)
  let stopBroker: (() => Promise<void>) | undefined
  let stopLookup: (() => Promise<void>) | undefined
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      try {
        await stopBroker?.()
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
    stopLookup = lookupEnabled
      ? await startLookupWriter({
          db: mongoDb,
          env: { ...process.env, RABBITMQ_VHOST: '/' },
          administrativeQueue: rabbitQueues.service('writer-administrative-context'),
        })
      : undefined
    if (!lookupEnabled) {
      const administrativeCollection = mongoDb.collection<{ _id: string }>('administrativeContexts')
      const administrativeConsumer = createAdministrativeProjectionConsumer(
        {
          updateOne: (filter, update, options) =>
            administrativeCollection.updateOne(filter, update, options),
          findOne: (filter) => administrativeCollection.findOne(filter),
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
            if (lookupEnabled && withIds) {
              const ready = acceptedLookupMessage(message, progress.deposit.rank)
              if (ready) await publishConfirmed(broker, publications.lookupAccepted, ready)
            }
          },
          progress,
        )
        for (const code of new Set(message.rows.map((row) => row.commune_insee?.trim()))) {
          if (code)
            await publication.cleanup(code).catch(() => logger.error('[writer] cleanup-deferred'))
        }
      },
      { report: (event) => logger.error(`[writer] ${event}`) },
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
