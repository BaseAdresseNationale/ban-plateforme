import type { ReadyBal } from '@ban/shared-lib'
import { record, requiredEnrichers, sourceHash } from '@ban/shared-lib'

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

export type { ReadyBal, RequiredEnricher } from '@ban/shared-lib'
export {
  canonicalJson,
  hash,
  record,
  requiredEnrichers,
  sourceHash,
  sourceRows,
} from '@ban/shared-lib'
export type AdministrativeContext = import('@ban/rabbitmq/pipeline').AdministrativeContextUpdate
export const parseReadyBal = (value: unknown): ReadyBal => {
  if (
    !record(value) ||
    typeof value.id !== 'string' ||
    !/^[\w.-]{1,128}$/.test(value.id) ||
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
