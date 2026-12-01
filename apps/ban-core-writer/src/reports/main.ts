import { MongoClient } from 'mongodb'

import { pool } from '@ban/prisma-client'

import type { ReportProjectionCollection } from './projection.js'
import { startReportService } from './service.js'

const required = (key: string) => {
  const value = process.env[key]
  if (!value) throw new Error(`Missing ${key}`)
  return value
}
const port = Number(required('RABBITMQ_PORT'))
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid RabbitMQ port')
let mongo: MongoClient | undefined
let collection: ReportProjectionCollection | undefined
if (process.env.REPORT_MONGO_ENABLED === 'true') {
  mongo = new MongoClient(required('REPORT_MONGO_URL'))
  await mongo.connect()
  collection = mongo
    .db(required('REPORT_MONGO_DB'))
    .collection('changeReports') as unknown as ReportProjectionCollection
}
const service = await startReportService(
  pool,
  {
    protocol: 'amqp',
    hostname: required('RABBITMQ_HOST'),
    port,
    user: required('RABBITMQ_USER'),
    password: required('RABBITMQ_PASSWORD'),
  },
  {
    collection,
    onError: (stage) => console.error(`[report-writer] ${stage} failed; queued work retained`),
  },
)
let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  await service.stop()
  await mongo?.close()
  await pool.end()
}
process.once('SIGINT', () => {
  void stop()
})
process.once('SIGTERM', () => {
  void stop()
})
