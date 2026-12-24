import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Db } from 'mongodb'
import { MongoClient } from 'mongodb'

import { readMongoEnvironment } from '@ban/config/connection'
import { canonicalBanUuid } from '@ban/shared-lib'

import { createMongoLookupStore, readContexts } from './mongo-store.js'
import { createLookupPublisher } from './publisher.js'

export const catchupOptions = (args: string[], env: NodeJS.ProcessEnv) => {
  const [databaseFlag, db, districtFlag, districtId, mode] = args
  if (
    databaseFlag !== '--database' ||
    !db ||
    db !== env.MONGO_DB ||
    !/^[a-zA-Z0-9_-]{1,63}$/.test(db) ||
    districtFlag !== '--district' ||
    !districtId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(districtId) ||
    !(args.length === 4 || (args.length === 5 && mode === '--apply'))
  )
    throw new Error('Expected --database NAME --district UUID [--apply]')
  return {
    db,
    districtId: canonicalBanUuid(districtId),
    apply: mode === '--apply',
    url: readMongoEnvironment(env).url,
  }
}

export const catchUpDistrict = async (db: Db, districtId: string, apply: boolean) => {
  const inspect = async () => {
    const { active, cached, unfinished } = await readContexts(db, districtId)
    if (!active) throw new Error('Missing active publication')
    if (!cached) throw new Error('Missing administrative cache')
    return { cached, activeRevision: active.revision, unfinished }
  }
  const { cached, activeRevision, unfinished } = await inspect()
  const pending = unfinished || activeRevision < cached.revision
  if (!apply || !pending)
    return {
      state: pending ? 'pending' : 'current',
      activeRevision,
      cachedRevision: cached.revision,
    }

  await createLookupPublisher(createMongoLookupStore(db)).refreshContext(cached)
  const after = await inspect()
  if (after.unfinished || after.activeRevision < Math.max(cached.revision, after.cached.revision))
    throw new Error('Administrative catch-up still pending')
  return {
    state: 'caught-up',
    activeRevision: after.activeRevision,
    cachedRevision: after.cached.revision,
  }
}

const main = async () => {
  const options = catchupOptions(process.argv.slice(2), process.env)
  const client = new MongoClient(options.url, {
    readPreference: 'primary',
    writeConcern: { w: 'majority' },
    serverSelectionTimeoutMS: 5000,
  })
  try {
    await client.connect()
    const result = await catchUpDistrict(client.db(options.db), options.districtId, options.apply)
    console.info(JSON.stringify(result))
  } finally {
    await client.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.error('[lookup-writer] Catch-up failed, verify target, cache and active publication')
    process.exitCode = 1
  })
}
