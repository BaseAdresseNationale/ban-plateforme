import type { Db } from 'mongodb'

import type { JsonObject, LookupAlias, LookupDocument, LookupManifest } from '@ban/shared-lib'
import { canonicalBanUuid, lookupCollections } from '@ban/shared-lib'

import { isLookupPayload } from './payload.js'

export class LookupUnavailable extends Error {
  constructor() {
    super('Lookup snapshot unavailable')
    this.name = 'LookupUnavailable'
  }
}
export interface LookupStore {
  aliases(id: string): Promise<unknown[]>
  manifest(districtId: string): Promise<unknown>
  document(documentId: string, versionId: string): Promise<unknown>
}
export type LookupReader = (id: string) => Promise<JsonObject | null>
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const alias = (value: unknown, id: string): value is LookupAlias =>
  record(value) &&
  value.alias === id &&
  ['_id', 'districtId', 'versionId', 'documentId'].every((key) => text(value[key])) &&
  (value.kind === 'district' || value.kind === 'toponym' || value.kind === 'address')
const manifest = (value: unknown, districtId: string): value is LookupManifest =>
  record(value) &&
  value._id === districtId &&
  value.schemaVersion === 1 &&
  text(value.versionId) &&
  text(value.sourceId) &&
  Number.isSafeInteger(value.generation) &&
  Number(value.generation) >= 0 &&
  Number.isSafeInteger(value.administrativeRevision) &&
  Number(value.administrativeRevision) >= 0 &&
  Number.isSafeInteger(value.documentCount) &&
  Number(value.documentCount) > 0 &&
  value.publishedAt instanceof Date &&
  Number.isFinite(value.publishedAt.getTime())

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

export const createLookupReader =
  (store: LookupStore): LookupReader =>
  async (inputId) => {
    const id = canonicalBanUuid(inputId)
    try {
      let inactive: Map<string, LookupManifest | null> | undefined
      for (let attempt = 0; attempt < 3; attempt++) {
        const candidates = await store.aliases(id)
        if (candidates.length === 0) return null
        if (candidates.length > 1000 || candidates.some((value) => !alias(value, id)))
          throw new LookupUnavailable()
        const aliases = candidates as LookupAlias[]
        const manifests = new Map<string, LookupManifest | null>()
        for (const districtId of new Set(aliases.map((value) => value.districtId))) {
          const value = await store.manifest(districtId)
          if (value !== null && !manifest(value, districtId)) throw new LookupUnavailable()
          manifests.set(districtId, value as LookupManifest | null)
        }
        const active = new Map<string, LookupAlias>()
        for (const value of aliases) {
          if (manifests.get(value.districtId)?.versionId !== value.versionId) continue
          const key = JSON.stringify([value.districtId, value.versionId, value.documentId])
          const previous = active.get(key)
          if (previous && previous.kind !== value.kind) throw new LookupUnavailable()
          active.set(key, value)
        }
        if (active.size > 1) throw new LookupUnavailable()
        if (active.size === 0) {
          // A cutover between alias and manifest reads can hide a still active object.
          if (attempt < 2) {
            inactive = manifests
            continue
          }
          if (!inactive || inactive.size !== manifests.size) throw new LookupUnavailable()
          for (const [district, current] of manifests) {
            if (!inactive.has(district) || inactive.get(district)?.versionId !== current?.versionId)
              throw new LookupUnavailable()
          }
          return null
        }
        inactive = undefined
        const selected = [...active.values()][0]
        const document = await store.document(selected.documentId, selected.versionId)
        if (document === null) {
          // Cleanup may have removed the version after its manifest was read.
          if (attempt < 2) continue
          throw new LookupUnavailable()
        }
        if (
          !record(document) ||
          document._id !== selected.documentId ||
          document.schemaVersion !== 1 ||
          document.versionId !== selected.versionId ||
          document.districtId !== selected.districtId ||
          document.kind !== selected.kind ||
          !text(document.banId) ||
          !text(document.legacyDeprecatedId) ||
          !isLookupPayload(selected.kind, document.payload) ||
          document.payload.banId !== document.banId ||
          (document.kind === 'district' && document.banId !== selected.districtId) ||
          (document.payload.banIdDistrict !== undefined &&
            document.payload.banIdDistrict !== selected.districtId) ||
          (record(document.payload.commune) &&
            document.payload.commune.banId !== undefined &&
            document.payload.commune.banId !== selected.districtId) ||
          document.payload.id !==
            (selected.kind === 'district'
              ? document.payload.codeCommune
              : document.legacyDeprecatedId)
        )
          throw new LookupUnavailable()
        if (
          id !== document.banId &&
          id !== document.legacyDeprecatedId &&
          !(selected.kind === 'district' && id === document.payload.codeCommune)
        )
          throw new LookupUnavailable()
        return document.payload
      }
      throw new LookupUnavailable()
    } catch {
      throw new LookupUnavailable()
    }
  }
