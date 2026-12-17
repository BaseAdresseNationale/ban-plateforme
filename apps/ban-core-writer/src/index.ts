import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { pgPool } from '@ban/api'
import { env } from '@ban/config'
import { logger } from '@ban/tools'

import { createWriterConsumer } from './consumer.js'
import { persistBal } from './persistBal.js'
import { publishMongo } from './publishMongo.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const mongoUrl =
  env.MONGO.username && env.MONGO.password
    ? `mongodb+srv://${env.MONGO.username}:${env.MONGO.password}@${env.MONGO.host}?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
    : `mongodb://${env.MONGO.host}:${env.MONGO.port}`
const mongoDbName = env.MONGO.db

export async function startWriter() {
  const mongoClient = new MongoClient(mongoUrl)
  await mongoClient.connect()
  const mongoDb = mongoClient.db(mongoDbName)

  const mongoCollections = {
    districts: mongoDb.collection('districts'),
    commonToponyms: mongoDb.collection('commonToponyms'),
    addresses: mongoDb.collection('addresses'),
  }

  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
  const subscription = await broker.subscribe(subscriptions.balReady)

  const consume = createWriterConsumer(
    pgPool,
    broker,
    async (message, progress) => {
      await persistBal(
        pgPool,
        message,
        async (objects, withIds) => {
          const session = mongoClient.startSession()
          try {
            await publishMongo(mongoCollections, objects, withIds, session)
          } finally {
            await session.endSession()
          }
        },
        progress,
      )
    },
    { report: (event) => logger.error(`[writer] ${event}`) },
  )
  subscription.on('message', (message, content, ack) => {
    return consume(content, message.properties.headers?.['writer-attempt'], ack).catch(() =>
      logger.error('[writer] acknowledgement-failed'),
    )
  })

  logger.log('[writer] En écoute sur bal.ready...')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await startWriter()
}
