import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { replacePostalAreas, updatePostalDatanova } from './administration.js'
import { createPostalApp } from './app.js'
import { loadPostalConfig } from './config.js'
import { createPostalLookup } from './lookup.js'
import { createPostalRepository } from './repository.js'

export function createPostalShutdown(
  server: { close(done: () => void): void; closeAllConnections(): void },
  pool: { end(): Promise<void> },
) {
  let stopping = false
  return () => {
    if (stopping) return
    stopping = true
    const fail = () => {
      clearTimeout(deadline)
      console.error('[postal-code] Unable to shut down cleanly')
      process.exit(1)
    }
    // Une lecture PostgreSQL peut survivre à la fermeture de sa connexion HTTP.
    const deadline = setTimeout(fail, 5000).unref()
    server.close(() => {
      void pool.end().then(() => clearTimeout(deadline), fail)
    })
    server.closeAllConnections()
  }
}

async function main() {
  const config = loadPostalConfig(process.env)
  // Seul le point d'entrée réseau charge le pool existant ; aucun .env personnel.
  const { pool } = await import('@ban/prisma-client')
  // Limite côté serveur PostgreSQL, y compris si le client HTTP se déconnecte.
  pool.options.connectionTimeoutMillis = 5000
  pool.options.statement_timeout = 5000
  pool.on('error', () => console.warn('[postal-code] Idle connection lost'))
  const app = createPostalApp({
    tokens: config.tokens,
    administration: config.adminEnabled
      ? {
          datanova: (input) => updatePostalDatanova(pool, input),
          areas: (cog, input) => replacePostalAreas(pool, cog, input),
        }
      : undefined,
    lookup: createPostalLookup(createPostalRepository(pool, config.toleranceMeters)),
  })
  const server = app.listen(config.port, config.host, () => {
    const address = server.address()
    if (address && typeof address !== 'string') {
      console.log(`[postal-code] HTTP ${config.host}:${address.port}`)
    }
  })
  const stop = createPostalShutdown(server, pool)
  server.on('error', () => {
    console.error('[postal-code] Unable to start HTTP listener')
    process.exitCode = 1
    stop()
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('[postal-code] Invalid configuration or startup failure')
    process.exitCode = 1
  })
}
