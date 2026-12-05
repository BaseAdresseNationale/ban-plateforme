export const shared = () => 'Hello from shared-lib'

export {
  EMPTY_TOPONYM_BAL_IDENTIFIER,
  canonicalBanUuid,
  getBalObjectIds,
  hasCompleteBanIds,
} from './bal-identities.js'
export type { ReadyBal, RequiredEnricher } from './enrichment-contract.js'
export {
  InvalidEnrichment,
  canonicalJson,
  hash,
  ownsField,
  record,
  requiredEnrichers,
  sourceHash,
  sourceRows,
} from './enrichment-contract.js'
export type {
  JsonObject,
  JsonValue,
  LookupAlias,
  LookupDocument,
  LookupKind,
  LookupManifest,
} from './lookup-contract.js'
export { lookupCollections } from './lookup-contract.js'
