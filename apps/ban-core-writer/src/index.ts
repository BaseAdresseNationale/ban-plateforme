import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import type { MongoCollections } from '@ban/api'
import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { hasCompleteBanIds, record } from '@ban/shared-lib'

import { createAdministrativeProjectionConsumer } from './administrative-context.js'
import { createCanonicalConsumer } from './canonical-consumer.js'
import { getBanObjectsFromBalRows } from './helper.js'
import { parseReadyBal } from './lookup/contracts.js'
import { startLookupWriter } from './lookup/worker.js'

/** Legacy PG/Mongo paths remain in place; lookup is an explicitly activated independent projection. */
export const startCanonicalWriter = async () => {
  const [
    { getPrismaClient, writeInMongoDb, writeInPgDb },
    { env },
    { logger },
    { rabbitmqConfig, subscriptions },
  ] = await Promise.all([
    import('@ban/api'),
    import('@ban/config'),
    import('@ban/tools'),
    import('./rabbitmq.config.js'),
  ])
  const prismaPg = getPrismaClient()
  const url =
    env.MONGO.username && env.MONGO.password
      ? `mongodb+srv://${encodeURIComponent(env.MONGO.username)}:${encodeURIComponent(env.MONGO.password)}@${env.MONGO.host}/?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
      : `mongodb://${env.MONGO.host}:${env.MONGO.port}`
  const mongoClient = new MongoClient(url)
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined,
    stopLookup: (() => Promise<void>) | undefined
  try {
    await mongoClient.connect()
    const db = mongoClient.db(env.MONGO.db)
    const collections = {
      districts: db.collection('districts'),
      commonToponyms: db.collection('commonToponyms'),
      addresses: db.collection('addresses'),
    } as unknown as MongoCollections
    broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    broker.on('error', () => logger.error('[writer] Broker unavailable'))
    const administrativeCollection = db.collection<{ _id: string }>('administrativeContexts')
    const administrative = createAdministrativeProjectionConsumer(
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
      logger.error('[writer] Administrative subscription unavailable'),
    )
    administrativeSubscription.on('message', (message, content, ack) => {
      void administrative(
        content,
        message.properties.headers?.['administrative-projection-attempts'],
        ack,
      ).catch(() => logger.error('[writer] Administrative acknowledgement failed'))
    })
    const consumer = createCanonicalConsumer(
      async (content) => {
        const parsed = typeof content === 'string' ? JSON.parse(content) : content
        if (
          !record(parsed) ||
          typeof parsed.id !== 'string' ||
          !Array.isArray(parsed.rows) ||
          !parsed.rows.every(record)
        )
          throw new Error('Invalid canonical BAL input')
        if (process.env.LOOKUP_ENABLED === '1') parseReadyBal(parsed)
        const isWithIds = hasCompleteBanIds(parsed.rows),
          objects = getBanObjectsFromBalRows(parsed.rows, 'fra', isWithIds)
        if (isWithIds) await writeInPgDb(prismaPg, objects)
        await writeInMongoDb(collections, objects, parsed.id)
      },
      () => logger.error('[writer] Canonical persistence requires retry'),
    )
    const subscription = await broker.subscribe(subscriptions.balReady)
    subscription.on('error', () => logger.error('[writer] Canonical subscription unavailable'))
    subscription.on('message', (_message, content, ack) => {
      void consumer(content, ack).catch(() =>
        logger.error('[writer] Canonical acknowledgement failed'),
      )
    })
    if (process.env.LOOKUP_ENABLED === '1') stopLookup = await startLookupWriter({ db })
    const active = broker
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        try {
          await stopLookup?.()
          await active.shutdown()
        } finally {
          await mongoClient.close()
          await prismaPg.$disconnect()
        }
      })())
  } catch (error) {
    try {
      await stopLookup?.()
      if (broker) await broker.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await mongoClient.close()
      await prismaPg.$disconnect()
    }
    throw new Error('BAN writer startup failed')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startCanonicalWriter()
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
      console.error('[writer] Startup failed')
      process.exitCode = 1
    })
}
