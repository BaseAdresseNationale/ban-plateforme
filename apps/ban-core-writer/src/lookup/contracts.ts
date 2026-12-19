import type { ReadyBal } from './enrichment-contract.js'
import { record, requiredEnrichers, sourceHash } from './enrichment-contract.js'

export class InvalidLookupInput extends Error {
  constructor(message = 'Invalid lookup input') {
    super(message)
    this.name = 'InvalidLookupInput'
  }
}
export class PublicationBusy extends Error {
  constructor() {
    super('Lookup preparation is already in progress')
    this.name = 'PublicationBusy'
  }
}

export type { ReadyBal, RequiredEnricher } from './enrichment-contract.js'
export {
  canonicalJson,
  hash,
  record,
  requiredEnrichers,
  sourceHash,
  sourceRows,
} from './enrichment-contract.js'
export type AdministrativeContext = import('@ban/rabbitmq/pipeline').AdministrativeContextUpdate
export const parseReadyBal = (value: unknown): ReadyBal => {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    !/^[\w.-]{1,128}$/.test(value.id) ||
    (value.canonicalRank !== undefined &&
      (typeof value.canonicalRank !== 'number' ||
        !Number.isSafeInteger(value.canonicalRank) ||
        value.canonicalRank < 1)) ||
    !Array.isArray(value.rows) ||
    value.rows.length === 0 ||
    value.rows.length > 100_000 ||
    !value.rows.every(record) ||
    !record(value.meta) ||
    !record(value.enrichment)
  ) {
    throw new InvalidLookupInput('Invalid BAL envelope')
  }
  const completed = value.enrichment.completed
  if (
    !Array.isArray(completed) ||
    requiredEnrichers.some((name) => !completed.includes(name)) ||
    value.enrichment.sourceHash !== sourceHash(value.id, value.rows)
  ) {
    throw new InvalidLookupInput('Missing or inconsistent required enrichments')
  }
  return value as unknown as ReadyBal
}
