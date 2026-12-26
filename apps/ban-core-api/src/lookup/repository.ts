import type { Db } from 'mongodb'

import type { LookupAlias, LookupDocument, LookupManifest, LookupStore } from '@ban/shared-lib'
import { lookupCollections } from '@ban/shared-lib'

export {
  type LookupReader,
  type LookupStore,
  LookupUnavailable,
  createLookupReader,
} from '@ban/shared-lib'

/** Only these three read collections are accessible from the lookup adapter. */
export const createMongoLookupStore = (db: Db): LookupStore => ({
  aliases: (id) =>
    db
      .collection<LookupAlias>(lookupCollections.aliases)
      .find({ alias: id }, { maxTimeMS: 5_000, readPreference: 'primary' })
      .limit(1001)
      .toArray(),
  manifest: (districtId) =>
    db
      .collection<LookupManifest>(lookupCollections.manifests)
      .findOne({ _id: districtId }, { maxTimeMS: 5_000, readPreference: 'primary' }),
  document: (documentId, versionId) =>
    db
      .collection<LookupDocument>(lookupCollections.documents)
      .findOne({ _id: documentId, versionId }, { maxTimeMS: 5_000, readPreference: 'primary' }),
})
