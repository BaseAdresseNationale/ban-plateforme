import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createReportApp } from './app.js'
import { reportConfiguration } from './config.js'
import { createDestinationPolicy, loadDestinationExceptions } from './destinations.js'
import { createReportReader } from './reads.js'
import { createEventRepository } from './repository.js'
import { createSubscriptionStore } from './subscriptions.js'

export async function startReportServer(environment = process.env) {
  const config = reportConfiguration(environment)
  if (environment !== process.env) throw new Error('Use an explicitly configured process')
  const destination = createDestinationPolicy(
    await loadDestinationExceptions(environment.BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE),
  )
  const database = (await import('@ban/prisma-client')).pool
  database.on('error', () => console.error('ban-report: database connection lost'))
  try {
    const app = createReportApp(
      createEventRepository(database),
      config.token,
      createReportReader(database),
      { subscriptions: createSubscriptionStore(database, destination) },
    )
    const server = await new Promise<ReturnType<typeof app.listen>>((resolveServer, reject) => {
      const listening = app.listen(config.port, config.host, (error) =>
        error ? reject(error) : resolveServer(listening),
      )
    })
    let stopping: Promise<void> | undefined
    return {
      server,
      stop: () =>
        (stopping ??= (async () => {
          await new Promise<void>((done, reject) =>
            server.close((error) => (error ? reject(error) : done())),
          )
          await database.end()
        })()),
    }
  } catch (error) {
    await database.end()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startReportServer()
    .then(({ server, stop }) => {
      const address = server.address()
      if (address && typeof address === 'object')
        console.info(`ban-report: http://${address.address}:${address.port}`)
      const shutdown = () => {
        void stop().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
    .catch(() => {
      console.error('ban-report: startup failed')
      process.exitCode = 1
    })
}
