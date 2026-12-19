export const shared = () => 'Hello from shared-lib'

export { canonicalBanUuid } from './ban-uuid.js'
export type {
  JsonObject,
  JsonValue,
  LookupAlias,
  LookupDocument,
  LookupKind,
  LookupManifest,
} from './lookup-contract.js'
export { lookupCollections } from './lookup-contract.js'
