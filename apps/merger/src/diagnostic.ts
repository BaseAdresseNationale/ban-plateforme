import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'

import { readMongoEnvironment } from '@ban/config/connection'
import { requiredEnrichers } from '@ban/shared-lib'

export const readEnrichmentStatus = async (db: Db, id: string) => {
  if (!/^[\w.-]{1,128}$/.test(id)) throw new Error('Invalid BAL processing identifier')
  const job = await db
    .collection<{ _id: string; status?: string; lastError?: unknown }>('enrichmentJobs')
    .findOne({ _id: id })
  const completions = await db.collection('enrichmentCompletions').find({ balId: id }).toArray()
  const received = requiredEnrichers.filter((service) =>
    completions.some((item) => item.service === service),
  )
  return {
    id,
    status: job?.status ?? 'not-found',
    received,
    missing: requiredEnrichers.filter((service) => !received.includes(service)),
    lastError: job?.lastError ?? null,
    readyPublished: job?.status === 'published' && received.length === requiredEnrichers.length,
  }
}
export const runEnrichmentDiagnostic = async (id: string) => {
  if (!id || !/^[\w.-]{1,128}$/.test(id)) throw new Error('Expected one BAL processing identifier')
  const mongo = readMongoEnvironment(process.env),
    client = new MongoClient(mongo.url, { readPreference: 'primary' })
  try {
    await client.connect()
    return await readEnrichmentStatus(client.db(mongo.db), id)
  } finally {
    await client.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runEnrichmentDiagnostic(process.argv[2] ?? '')
    .then((value) => console.log(JSON.stringify(value, null, 2)))
    .catch(() => {
      console.error('[merger] Diagnostic unavailable')
      process.exitCode = 1
    })
}
