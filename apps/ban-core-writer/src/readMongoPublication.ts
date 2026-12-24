import type { Db, Document } from 'mongodb'

import type { MongoKind } from './mongoDocuments.js'
import { createMongoPublication } from './mongoPublication.js'

/** Les anciennes collections ne sont lisibles qu'en l'absence de toute version active. */
export async function readMongoPublication(db: Db, codeInsee: string) {
  const partition = codeInsee.trim()
  const store = createMongoPublication(db)
  const known = await store.hasManifest(partition)
  const active = await store.readActive(partition)
  if (active) return { mode: 'versioned' as const, complete: true as const, ...active }
  const retired = {
    mode: 'retired' as const,
    complete: false as const,
    districts: [],
    commonToponyms: [],
    addresses: [],
  }
  if (known) return retired
  const legacy: Record<MongoKind, Document[]> = { districts: [], commonToponyms: [], addresses: [] }
  for (const kind of Object.keys(legacy) as MongoKind[]) {
    legacy[kind] = await db.collection(kind).find({ 'meta.insee.cog': partition }).toArray()
  }
  // Une activation survenue pendant la lecture héritée doit prendre priorité.
  const appeared = await store.hasManifest(partition)
  const switched = await store.readActive(partition)
  if (switched) return { mode: 'versioned' as const, complete: true as const, ...switched }
  if (appeared) return retired
  return { mode: 'legacy' as const, complete: false as const, ...legacy }
}
