import type { Db } from 'mongodb'

import { InvalidLookupInput, type ReadyBal, hash, parseReadyBal } from './contracts.js'
import { lookupStorageCollections } from './mongo-store.js'
import { inputHash } from './publisher.js'

const journal = (db: Db) =>
  db.collection<{
    _id: string
    generation: number
    acceptedHash: string
    districtIds: string[]
    inputHash: string
  }>(lookupStorageCollections.messages, {
    readPreference: 'primary',
    writeConcern: { w: 'majority' },
  })

function identity(bal: ReadyBal) {
  if (!bal.canonicalRank) throw new InvalidLookupInput('Missing canonical rank')
  return { _id: bal.id, generation: bal.canonicalRank, acceptedHash: hash(bal) }
}

/** Seul le relais lit la demande clôturée en PostgreSQL. Il réserve le journal avant l’envoi. */
export async function registerAccepted(db: Db, bal: ReadyBal) {
  const districts = new Set<string>()
  for (const row of bal.rows) {
    if (typeof row.id_ban_commune !== 'string') throw new InvalidLookupInput('Missing district')
    districts.add(row.id_ban_commune)
  }
  await journal(db).updateOne(
    identity(bal),
    { $setOnInsert: { districtIds: [...districts].sort(), inputHash: inputHash(bal) } },
    { upsert: true },
  )
}

export async function requireAccepted(db: Db, content: unknown) {
  const expected = identity(parseReadyBal(content))
  const receipt = await journal(db).findOne(expected, { projection: { _id: 1 } })
  if (!receipt) throw new InvalidLookupInput('No matching canonical acceptance')
}
