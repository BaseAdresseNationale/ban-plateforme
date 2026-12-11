import { MongoClient } from 'mongodb'

import { createCommuneStatusService, createRevisionStatusReader } from './commune-status.js'
import { createCurrentRevisionReader } from './current-revisions.js'
import { createPublishedCommuneReader, createPublishedCommuneStore } from './published-communes.js'
import { createReportReader } from './reads.js'
import type { Database } from './repository.js'
import type { StatusConfiguration } from './status-config.js'
import { createStatusDatabase } from './status-database.js'

export function createStatusRuntime(config: StatusConfiguration | undefined, database: Database) {
  if (!config)
    return {
      read: async () => {
        throw new Error('Commune status dependencies unavailable')
      },
      close: async () => {},
    }
  let client: MongoClient
  let current: ReturnType<typeof createCurrentRevisionReader>
  try {
    current = createCurrentRevisionReader({ baseUrl: config.depotUrl })
    // Connexion paresseuse : une panne Mongo ne bloque ni la collecte ni les autres lectures.
    client = new MongoClient(config.mongoUri, {
      serverSelectionTimeoutMS: 2_000,
      connectTimeoutMS: 2_000,
      socketTimeoutMS: 3_000,
      maxPoolSize: 8,
      minPoolSize: 0,
    })
  } catch {
    throw new Error('Invalid commune status configuration')
  }
  const published = createPublishedCommuneReader(
    createPublishedCommuneStore(client.db(config.mongoDb)),
  )
  const read = async (cogs: readonly string[]) => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const bounded = createStatusDatabase(database, controller.signal)
    try {
      return await Promise.race([
        createCommuneStatusService({
          history: createReportReader(bounded),
          published: (values) => published(values, controller.signal),
          current,
          revisionStatuses: createRevisionStatusReader(bounded),
        })(cogs),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort()
            reject(new Error('Commune status deadline exceeded'))
          }, 15_000)
        }),
      ])
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  let closing: Promise<void> | undefined
  return { read, close: () => (closing ??= client.close()) }
}
