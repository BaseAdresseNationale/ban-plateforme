import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { readMongoEnvironment, readRabbitEnvironment } from '@ban/config/connection'
import { publishConfirmed, shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { record } from '@ban/shared-lib'

import { createMergerConsumer } from './consumer.js'
import { createMongoEnrichmentStore } from './durable.js'
import { createEnrichmentMerger } from './merge.js'
import { createMergerRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'

export const startMerger = async (
  runtime: {
    db?: Db
    env?: Record<string, string | undefined>
    createBroker?: typeof rascal.BrokerAsPromised.create
  } = {},
) => {
  const env = runtime.env ?? process.env,
    { connection, vhost } = readRabbitEnvironment(env),
    mongo = runtime.db ? undefined : readMongoEnvironment(env)
  let client: MongoClient | undefined,
    broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    if (mongo) {
      client = new MongoClient(mongo.url, {
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
      })
      await client.connect()
    }
    const db = runtime.db ?? client?.db(mongo?.db)
    if (!db) throw new Error('Merger database unavailable')
    const store = createMongoEnrichmentStore(db)
    await store.initialize()
    broker = await (runtime.createBroker ?? rascal.BrokerAsPromised.create)(
      createMergerRabbitConfig(connection, vhost),
    )
    broker.on('error', () => console.error('[merger] Broker unavailable'))
    const active = broker,
      merger = createEnrichmentMerger(
        (content) => publishConfirmed(active, publications.ready, content),
        store,
      )
    const consumer = createMergerConsumer(merger.accept, broker)
    const subscription = await broker.subscribe(subscriptions.balEnriched)
    subscription.on('error', () => console.error('[merger] Subscription unavailable'))
    subscription.on('message', (message, content, ack) => {
      const retried =
        record(content) && typeof content.service === 'string' && 'original' in content
      const service = retried
        ? String(content.service)
        : (message.fields.routingKey.split('.').pop() ?? '')
      const input = retried ? content.original : content
      void consumer(input, service, message.properties.headers?.['merger-attempts'], ack).catch(
        () => console.error('[merger] Acknowledgement failed'),
      )
    })
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        try {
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
    throw new Error('Merger startup failed')
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startMerger()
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
      console.error('[merger] Startup failed')
      process.exitCode = 1
    })
}
