/** Shared read contract only. Preparation and publication belong to ban-core-writer. */
export const lookupCollections = {
  aliases: 'lookupAliases',
  documents: 'lookupDocuments',
  manifests: 'lookupManifests',
  requests: 'lookupRequests',
  sources: 'lookupSources',
  versions: 'lookupVersions',
  counters: 'lookupCounters',
} as const

export type LookupKind = 'district' | 'toponym' | 'address'
export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject
export interface JsonObject {
  [key: string]: JsonValue
}

export interface LookupManifest {
  _id: string
  schemaVersion: 1
  versionId: string
  sourceId: string
  generation: number
  administrativeRevision: number
  publishedAt: Date
  documentCount: number
}

export interface LookupAlias {
  _id: string
  alias: string
  districtId: string
  versionId: string
  documentId: string
  kind: LookupKind
}

export interface LookupDocument {
  _id: string
  schemaVersion: 1
  districtId: string
  versionId: string
  kind: LookupKind
  banId: string
  legacyDeprecatedId: string
  payload: JsonObject
}
