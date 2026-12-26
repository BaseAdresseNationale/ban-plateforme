import type { Server } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'

import type { CoreAppOptions } from './app.js'
import { createCoreApp } from './app.js'
import { readCoreApiConfig, readReportClientTokens, readReportUrl } from './config.js'
import { createLookupReader, createMongoLookupStore } from './lookup/repository.js'
import { brokerAvailable, startBroker } from './rabbitmq.broker.js'
import { createSessionReader, loadAccounts } from './routes/alerts/accounts.js'
import { createAlertProxy } from './routes/alerts/index.js'
import { createHealthCheck } from './routes/health/index.js'

type LegacyRuntime = Pick<CoreAppOptions, 'balRoutes' | 'dataRoutes' | 'reportRoutes'> & {
  readSession?: ReturnType<typeof createSessionReader>
  probePostgres?(): Promise<unknown>
  probeRabbit?(): boolean
  close(): Promise<void>
}
interface Runtime {
  env?: NodeJS.ProcessEnv
  loadLegacy?: (uploadDirectory?: string) => Promise<LegacyRuntime>
  connectMongo?: (
    uri: string,
    database: string,
  ) => Promise<{ db: Db; connect?(): Promise<unknown>; close(): Promise<void> }>
  report?: (event: string) => void
  uploadDirectory?: string
}

async function loadLegacyRuntime(uploadDirectory?: string): Promise<LegacyRuntime> {
  // Existing export/report routes initialize their PG/RabbitMQ modules only at explicit startup.
  const [
    { default: dataRoutes },
    { default: reportRoutes },
    { rabbitmqConfigForAttempt },
    { createBalRouter },
    { default: rascal },
    { pgPool },
  ] = await Promise.all([
    import('./routes/data/index.js'),
    import('./routes/reports/index.js'),
    import('./rabbitmq.config.js'),
    import('./routes/bal/index.js'),
    import('rascal'),
    import('@ban/api'),
  ])
  let stopBroker: (() => Promise<void>) | undefined
  const close = async () => {
    try {
      await stopBroker?.()
    } finally {
      await pgPool.end()
    }
  }
  try {
    pgPool.options.connectionTimeoutMillis = 3_000
    pgPool.options.query_timeout = 5_000
    pgPool.on('error', () => console.error('[ban-core-api] Idle PostgreSQL connection lost'))
    stopBroker = await startBroker((signal) =>
      rascal.BrokerAsPromised.create(rabbitmqConfigForAttempt(signal)),
    )
    return {
      dataRoutes,
      reportRoutes,
      balRoutes: createBalRouter(uploadDirectory),
      readSession: createSessionReader(pgPool),
      probePostgres: () => pgPool.query('SELECT 1'),
      probeRabbit: brokerAvailable,
      close,
    }
  } catch {
    await close()
    throw new Error('API routes startup failed')
  }
}

export async function startCoreApi(runtime: Runtime = {}) {
  // Preserve the usual entry point's existing dotenv loading, only at explicit startup.
  if (runtime.env === undefined) await import('@ban/config')
  const env = runtime.env ?? process.env
  const config = readCoreApiConfig(env)
  const reportUrl = readReportUrl(env)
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
          return {
            db: client.db(database),
            connect: () => client.connect(),
            close: () => client.close(),
          }
        } catch {
          await client.close()
          throw new Error('Mongo unavailable')
        }
      })
    )(config.mongoUri, config.mongoDatabase)
    legacy = await (runtime.loadLegacy ?? loadLegacyRuntime)(runtime.uploadDirectory)
    // A failed initial auto-connect leaves a closed topology. Explicit connect() shares
    // the driver's connection lock and is a no-op on an already connected client.
    const { db, connect } = mongo
    const read = createLookupReader(createMongoLookupStore(db))
    const alertRoutes = reportUrl
      ? createAlertProxy({
          baseUrl: reportUrl,
          readSession: legacy.readSession,
          accounts: await loadAccounts(
            env.BAN_REPORT_ACCOUNTS_FILE,
            [env.BAN_REPORT_INTERNAL_TOKEN, env.DISTRICT_ADMIN_INTERNAL_TOKEN].filter(
              (token): token is string => Boolean(token),
            ),
          ),
          internalToken: env.BAN_REPORT_INTERNAL_TOKEN ?? '',
          otherInternalTokens: env.DISTRICT_ADMIN_INTERNAL_TOKEN
            ? [env.DISTRICT_ADMIN_INTERNAL_TOKEN]
            : [],
          clientTokens: readReportClientTokens(env),
        })
      : undefined
    const app = createCoreApp({
      alertRoutes,
      ...legacy,
      lookup: async (id) => {
        await connect?.()
        return read(id)
      },
      health: createHealthCheck({
        mongodb: async () => {
          await connect?.()
          return db.command({ ping: 1 }, { timeoutMS: 3_000 })
        },
        postgresql: legacy.probePostgres,
        rabbitmq: legacy.probeRabbit,
      }),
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
