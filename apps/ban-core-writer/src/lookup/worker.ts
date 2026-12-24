import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { readMongoEnvironment, readRabbitEnvironment } from '@ban/config/connection'
import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'

import { createAdministrativeProjectionConsumer } from '../administrative-context.js'
import { requireAccepted } from './admission.js'
import { createLookupConsumer } from './consumer.js'
import { createMongoLookupStore } from './mongo-store.js'
import { createLookupPublisher } from './publisher.js'
import { createLookupRabbitConfig, lookupSubscriptions } from './rabbitmq.config.js'
import { createRefreshQueue } from './refresh.js'

export const startLookupWriter = async (
  runtime: {
    db?: Db
    env?: Record<string, string | undefined>
    createBroker?: typeof rascal.BrokerAsPromised.create
    administrativeQueue?: string
  } = {},
) => {
  const env = runtime.env ?? process.env,
    { connection, vhost } = readRabbitEnvironment(env)
  const mongo = runtime.db ? undefined : readMongoEnvironment(env)
  let client: MongoClient | undefined,
    broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  const report = (event: string) => console.info(`[lookup-writer] ${event}`)
  try {
    if (mongo) {
      client = new MongoClient(mongo.url, {
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      })
      await client.connect()
    }
    const db = runtime.db ?? client?.db(mongo?.db)
    if (!db) throw new Error('Lookup Mongo database unavailable')
    const store = createMongoLookupStore(db)
    await store.initialize()
    const publisher = createLookupPublisher(store)
    const queue = createRefreshQueue(db, publisher.refreshContext, report)
    await queue.cache.createIndex({ 'lookupRefresh.dueAt': 1 }, { sparse: true })
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(
      createLookupRabbitConfig(
        connection,
        vhost,
        undefined,
        undefined,
        runtime.administrativeQueue,
      ),
    )
    broker.on('error', () => report('broker-unavailable'))
    const consumer = createLookupConsumer(
      async (content) => {
        await requireAccepted(db, content)
        const result = await publisher.publishBal(content)
        // Cleanup is maintenance after a coherent publication, never a condition for partial visibility.
        const rows =
          typeof content === 'object' &&
          content !== null &&
          'rows' in content &&
          Array.isArray(content.rows)
            ? content.rows
            : []
        for (const districtId of new Set(rows.map((row) => row.id_ban_commune))) {
          if (typeof districtId !== 'string') continue
          try {
            const active = await store.manifest(districtId)
            if (active) await queue.clearPublished(districtId, active.administrativeRevision)
            await publisher.cleanup(districtId)
          } catch {
            report('cleanup-deferred')
          }
        }
        return result
      },
      broker,
      report,
    )
    const subscription = await broker.subscribe(lookupSubscriptions.ready)
    subscription.on('error', () => report('lookup-subscription-unavailable'))
    subscription.on('message', (message, content, ack) => {
      void consumer(content, message.properties.headers?.['lookup-attempts'], ack).catch(() =>
        report('acknowledgement-failed'),
      )
    })
    const administrative = createAdministrativeProjectionConsumer(
      {
        updateOne: (filter, update, options) => queue.cache.updateOne(filter, update, options),
        findOne: (filter) => queue.cache.findOne(filter, { projection: { lookupRefresh: 0 } }),
      },
      broker,
      queue.refresh,
      report,
    )
    const administrativeSubscription = await broker.subscribe(lookupSubscriptions.administrative)
    administrativeSubscription.on('error', () => report('administrative-subscription-unavailable'))
    administrativeSubscription.on('message', (message, content, ack) => {
      void administrative(
        content,
        message.properties.headers?.['administrative-projection-attempts'],
        ack,
      ).catch(() => report('administrative-acknowledgement-failed'))
    })
    const stopQueue = queue.start()
    const active = broker
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        try {
          await stopQueue()
          await active.shutdown()
        } finally {
          await client?.close()
        }
      })())
  } catch (error) {
    try {
      if (broker) await broker.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await client?.close()
    }
    throw new Error('Lookup writer startup failed')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startLookupWriter()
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
      console.error('[lookup-writer] Startup failed')
      process.exitCode = 1
    })
}
