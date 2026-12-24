import type { Server } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'

import { shutdownFailedBroker } from '@ban/rabbitmq/pipeline'

import type { CoreAppOptions } from './app.js'
import { createCoreApp } from './app.js'
import { readCoreApiConfig } from './config.js'
import { createLookupReader, createMongoLookupStore } from './lookup/repository.js'

type LegacyRuntime = Pick<CoreAppOptions, 'balRoutes' | 'dataRoutes' | 'reportRoutes'> & {
  close(): Promise<void>
}
interface Runtime {
  env?: NodeJS.ProcessEnv
  loadLegacy?: (uploadDirectory?: string) => Promise<LegacyRuntime>
  connectMongo?: (uri: string, database: string) => Promise<{ db: Db; close(): Promise<void> }>
  report?: (event: string) => void
  uploadDirectory?: string
}

async function loadLegacyRuntime(uploadDirectory?: string): Promise<LegacyRuntime> {
  // Existing export/report routes initialize their PG/RabbitMQ modules only at explicit startup.
  const [
    { default: dataRoutes },
    { default: reportRoutes },
    { rabbitmqConfig },
    { setRabbitMqBroker },
    { createBalRouter },
    { default: rascal },
    { pgPool },
  ] = await Promise.all([
    import('./routes/data/index.js'),
    import('./routes/reports/index.js'),
    import('./rabbitmq.config.js'),
    import('./rabbitmq.broker.js'),
    import('./routes/bal/index.js'),
    import('rascal'),
    import('@ban/api'),
  ])
  let acquired: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  try {
    const broker = await rascal.BrokerAsPromised.create(rabbitmqConfig)
    acquired = broker
    broker.on('error', () => console.error('[ban-core-api] Broker unavailable'))
    const balRoutes = createBalRouter(uploadDirectory)
    setRabbitMqBroker(broker)
    return {
      dataRoutes,
      reportRoutes,
      balRoutes,
      async close() {
        try {
          await broker.shutdown()
        } finally {
          await pgPool.end()
        }
      },
    }
  } catch (error) {
    try {
      if (acquired) await acquired.shutdown()
      else await shutdownFailedBroker(error)
    } finally {
      await pgPool.end()
    }
    throw new Error('API broker startup failed')
  }
}

export async function startCoreApi(runtime: Runtime = {}) {
  // Preserve the usual entry point's existing dotenv loading, only at explicit startup.
  if (runtime.env === undefined) await import('@ban/config')
  const config = readCoreApiConfig(runtime.env ?? process.env)
  const report = runtime.report ?? ((event: string) => console.info(`[ban-core-api] ${event}`))
  let mongo: Awaited<ReturnType<NonNullable<Runtime['connectMongo']>>> | undefined
  let legacy: LegacyRuntime | undefined
  let server: Server | undefined
  try {
    mongo = await (
      runtime.connectMongo ??
      (async (uri, database) => {
        const client = new MongoClient(uri, {
          serverSelectionTimeoutMS: 5_000,
          readPreference: 'primary',
        })
        try {
          await client.connect()
          return { db: client.db(database), close: () => client.close() }
        } catch {
          await client.close()
          throw new Error('Mongo unavailable')
        }
      })
    )(config.mongoUri, config.mongoDatabase)
    legacy = await (runtime.loadLegacy ?? loadLegacyRuntime)(runtime.uploadDirectory)
    const app = createCoreApp({
      ...legacy,
      lookup: createLookupReader(createMongoLookupStore(mongo.db)),
    })
    server = await new Promise<Server>((resolveServer, reject) => {
      const listener = app.listen(config.port, config.host, () => {
        resolveServer(listener)
      })
      listener.once('error', reject)
    })
    const activeServer = server,
      activeMongo = mongo,
      activeLegacy = legacy
    let stopping: Promise<void> | undefined
    report('ready')
    const address = server.address()
    if (address && typeof address !== 'string') report(`HTTP ${config.host}:${address.port}`)
    return {
      app,
      server,
      stop: () =>
        (stopping ??= (async () => {
          try {
            await new Promise<void>((done, failed) => {
              activeServer.close((error) => (error ? failed(error) : done()))
              activeServer.closeIdleConnections()
            })
          } finally {
            try {
              await activeLegacy.close()
            } finally {
              await activeMongo.close()
            }
          }
        })()),
    }
  } catch {
    try {
      server?.close()
    } finally {
      try {
        await legacy?.close()
      } finally {
        await mongo?.close()
      }
    }
    throw new Error('API startup failed')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startCoreApi()
    .then(({ stop }) => {
      const shutdown = () => {
        void stop().catch(() => {
          console.error('[ban-core-api] Shutdown failed')
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('[ban-core-api] Startup failed')
      process.exitCode = 1
    })
}
