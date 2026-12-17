import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { pgPool } from '@ban/api'
import { env } from '@ban/config'
import type { BalMessage } from '@ban/rabbitmq'
import { logger } from '@ban/tools'

import { parseWriterMessage, withDeposit } from './deposit.js'
import { persistBal } from './persistBal.js'
import { publishMongo } from './publishMongo.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const mongoUrl =
  env.MONGO.username && env.MONGO.password
    ? `mongodb+srv://${env.MONGO.username}:${env.MONGO.password}@${env.MONGO.host}?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
    : `mongodb://${env.MONGO.host}:${env.MONGO.port}`
const mongoDbName = env.MONGO.db

async function main() {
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

  subscription.on(
    'message',
    async (_message, content: BalMessage | string, ackOrNack: (error?: Error) => void) => {
      try {
        const parsed = parseWriterMessage(content)

        await withDeposit(pgPool, parsed, async (progress) =>
          persistBal(
            pgPool,
            parsed,
            async (objects, withIds) => {
              const session = mongoClient.startSession()
              try {
                await publishMongo(mongoCollections, objects, withIds, session)
              } finally {
                await session.endSession()
              }
            },
            progress,
          ),
        )

        ackOrNack()
      } catch (err) {
        logger.error('[writer] Échec du traitement BAL', {
          type: err instanceof Error ? err.name : 'UnknownError',
        })
        ackOrNack(err instanceof Error ? err : new Error('Writer processing failed'))
      }
    },
  )

  logger.log('[writer] En écoute sur bal.ready...')
}

await main()
