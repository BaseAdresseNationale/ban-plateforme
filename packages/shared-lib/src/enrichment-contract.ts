import { createHash } from 'node:crypto'

export const requiredEnrichers = [
  'beautifier',
  'target-key',
  'old-district',
  'postal-code',
  'ban-district-admin',
] as const
export type RequiredEnricher = (typeof requiredEnrichers)[number]
export class InvalidEnrichment extends Error {
  constructor() {
    super('Invalid or inconsistent BAL enrichment')
    this.name = 'InvalidEnrichment'
  }
}
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
export const ownsField = (service: RequiredEnricher, key: string): boolean => {
  switch (service) {
    case 'beautifier':
      return key.startsWith('ban_enrich_beautified_')
    case 'target-key':
      return (
        key.startsWith('ban_enrich_ban_target_keys_') ||
        key.startsWith('ban_enrich_legacy_deprecated_id_') ||
        ['ban_enrich_deprecated_cle_interop', 'ban_enrich_retained_cle_interop'].includes(key)
      )
    case 'old-district':
      return (
        key.startsWith('ban_enrich_old_district_') ||
        ['ban_enrich_main_cog', 'ban_enrich_is_main_cog'].includes(key)
      )
    case 'postal-code':
      return key === 'ban_enrich_postal'
    case 'ban-district-admin':
      return key === 'ban_enrich_administrative_context'
  }
}
export const canonicalJson = (value: unknown): string => {
  if (value === undefined) return 'null'
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (record(value))
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  throw new InvalidEnrichment()
}
export const hash = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex')
export const sourceRows = (rows: Record<string, unknown>[]) =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => !requiredEnrichers.some((service) => ownsField(service, key)),
      ),
    ),
  )
export const sourceHash = (id: string, rows: Record<string, unknown>[]) =>
  hash({ id, rows: sourceRows(rows) })
export interface ReadyBal {
  id: string
  rows: Record<string, unknown>[]
  meta: Record<string, unknown>
  enrichment: { sourceHash: string; completed: RequiredEnricher[] }
}
