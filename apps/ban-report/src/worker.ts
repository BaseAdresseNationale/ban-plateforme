import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import rascal from 'rascal'

import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/report'

import { reportDatabase, reportEnabled } from './config.js'
import { createEventConsumer, listenForEvents } from './consumer.js'
import { createDeliveryStore, runDeliveryBatch } from './deliveries.js'
import { createDestinationPolicy, loadDestinationExceptions } from './destinations.js'
import { createReportRabbitConfig } from './rabbitmq.config.js'
import { createEventRepository } from './repository.js'
import { createWebhookSender } from './webhook.js'

export async function startReportWorker() {
  reportDatabase(process.env)
  const required = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error('Missing report broker configuration')
    return value
  }
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid report broker configuration')
  const hostname = required('RABBITMQ_HOST')
  const config = createReportRabbitConfig(
    {
      protocol: ['127.0.0.1', 'localhost', '::1', 'rabbitmq'].includes(hostname) ? 'amqp' : 'amqps',
      hostname,
      port,
      user: required('RABBITMQ_USER'),
      password: required('RABBITMQ_PASSWORD'),
    },
    process.env.RABBITMQ_VHOST ?? '/',
    process.env.BAN_REPORT_NAMESPACE ?? 'ban.report',
    30_000,
    process.env.BAN_REPORT_EXCHANGE,
  )
  const destination = createDestinationPolicy(
    await loadDestinationExceptions(process.env.BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE),
  )
  const database = (await import('@ban/prisma-client')).pool
  database.on('error', () => console.error('ban-report: database connection lost'))
  let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    broker = await rascal.BrokerAsPromised.create(config)
    broker.on('error', () => console.error('ban-report: broker unavailable'))
    const active = broker
    const consumer = createEventConsumer(createEventRepository(database), {
      retry: (value, attempt) =>
        publishConfirmed(active, 'reportRetry', value, {
          'report-attempts': attempt,
        }),
      failed: (reason, event) => publishConfirmed(active, 'reportFailed', { reason, event }),
    })
    const subscription = await broker.subscribe('reportCollect')
    subscription.on('error', () => console.error('ban-report: subscription unavailable'))
    listenForEvents(subscription, consumer)
    let running: Promise<unknown> | undefined
    const store = createDeliveryStore(database),
      sender = createWebhookSender(destination)
    const shutdown = new AbortController()
    const timer = setInterval(() => {
      if (running !== undefined) return
      running = runDeliveryBatch(store, sender, undefined, shutdown.signal)
        .catch(() => console.error('ban-report: delivery processing unavailable'))
        .finally(() => {
          running = undefined
        })
    }, 1000)
    let stopping: Promise<void> | undefined
    return () =>
      (stopping ??= (async () => {
        shutdown.abort()
        clearInterval(timer)
        await running
        try {
          await active.shutdown()
        } finally {
          await database.end()
        }
      })())
  } catch (error) {
    try {
      if (broker) await broker.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await database.end()
    }
    throw error
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href &&
  reportEnabled(process.env)
) {
  startReportWorker()
    .then((stop) => {
      console.info('ban-report: worker ready')
      const shutdown = () => {
        void stop().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('ban-report: worker startup failed')
      process.exitCode = 1
    })
}
