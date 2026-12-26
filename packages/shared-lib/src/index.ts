export const shared = () => 'Hello from shared-lib'

export {
  EMPTY_TOPONYM_BAL_IDENTIFIER,
  getBalObjectIds,
  hasCompleteBanIds,
  isToponymWithoutAddress,
} from './bal-identities.js'
export { canonicalBanUuid } from './ban-uuid.js'
export {
  type JsonObject,
  type JsonValue,
  type LookupAlias,
  type LookupDocument,
  type LookupKind,
  type LookupManifest,
  lookupCollections,
} from './lookup-contract.js'
export { isLookupPayload } from './lookup-payload.js'
export {
  type LookupReader,
  type LookupStore,
  LookupUnavailable,
  createLookupReader,
} from './lookup-reader.js'
