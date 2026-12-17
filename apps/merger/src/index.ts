import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { createMerger } from './consumer.js'
import { createMongoMergerStore } from './mongoStore.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

export async function startMerger() {
  const url = process.env.MERGER_MONGO_URL
  const database = process.env.MERGER_MONGO_DB
  if (!url || !database) throw new Error('MERGER_MONGO_URL et MERGER_MONGO_DB sont requis')

  const client = new MongoClient(url)
  try {
    await client.connect()
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    try {
      const subscription = await broker.subscribe(subscriptions.balEnriched)
      const merge = createMerger(createMongoMergerStore(client.db(database)), broker)
      subscription.on('message', (message, content, acknowledge) =>
        merge(message.fields.routingKey, content, acknowledge),
      )
    } catch (error) {
      await broker.shutdown()
      throw error
    }
    console.log('[merger] En écoute...')
  } catch (error) {
    await client.close()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startMerger()
  } catch {
    console.error('[merger] Démarrage impossible : vérifier la configuration RabbitMQ et MongoDB')
    process.exitCode = 1
  }
}
