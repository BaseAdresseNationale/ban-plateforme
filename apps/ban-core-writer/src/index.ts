import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { pgPool } from '@ban/api'
import { env } from '@ban/config'
import { logger } from '@ban/tools'

import { createWriterConsumer } from './consumer.js'
import { createMongoPublication } from './mongoPublication.js'
import { persistBal } from './persistBal.js'
import { rabbitmqConfig, subscriptions } from './rabbitmq.config.js'
import type { ReportProjectionCollection } from './reports/projection.js'
import { startReportService } from './reports/service.js'

const mongoUrl =
  env.MONGO.username && env.MONGO.password
    ? `mongodb+srv://${env.MONGO.username}:${env.MONGO.password}@${env.MONGO.host}?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`
    : `mongodb://${env.MONGO.host}:${env.MONGO.port}`
const mongoDbName = env.MONGO.db

export async function startWriter() {
  const mongoClient = new MongoClient(mongoUrl)
  await mongoClient.connect()
  const mongoDb = mongoClient.db(mongoDbName)

  const publication = createMongoPublication(mongoDb)
  await publication.initialize()

  const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
  const reportService = await startReportService(
    pgPool,
    {
      protocol: 'amqp',
      hostname: env.RABBIT.host,
      port: env.RABBIT.port,
      user: env.RABBIT.user,
      password: env.RABBIT.password,
    },
    {
      collection:
        process.env.REPORT_MONGO_ENABLED === 'true'
          ? (mongoDb.collection('changeReports') as unknown as ReportProjectionCollection)
          : undefined,
      onError: (stage) => logger.error(`[writer] report ${stage} failed; queued work retained`),
    },
  )
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    await reportService.stop()
    await broker.shutdown()
    await mongoClient.close()
    await pgPool.end()
  }
  const subscription = await broker.subscribe(subscriptions.balReady)

  const consume = createWriterConsumer(
    pgPool,
    broker,
    async (message, progress) => {
      await persistBal(
        pgPool,
        message,
        (objects, withIds) => publication.publish(progress.deposit, objects, withIds),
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const stop = await startWriter()
  process.once('SIGINT', () => {
    void stop()
  })
  process.once('SIGTERM', () => {
    void stop()
  })
}
