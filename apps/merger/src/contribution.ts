import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import type { BalMessage, BalRow } from '@ban/rabbitmq'
import { balEnrichers } from '@ban/rabbitmq/pipeline'

export const expectedEnrichers = balEnrichers
export type Enricher = (typeof expectedEnrichers)[number]

type IndexedRow = BalRow & { __balRowIndex: number }
export interface Contribution extends BalMessage {
  rows: IndexedRow[]
}

export class InvalidContribution extends Error {
  override name = 'InvalidContribution'
}

export class OversizedFusion extends InvalidContribution {}

export function enricherFromRoutingKey(routingKey: string): Enricher {
  const enricher = expectedEnrichers.find((name) => routingKey === `bal.enriched.${name}`)
  if (!enricher) throw new InvalidContribution('Unknown enrichment route')
  return enricher
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rowIndex(value: unknown) {
  const index = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
    throw new InvalidContribution('Invalid BAL row index')
  }
  return index
}

export function parseContribution(input: unknown): Contribution {
  let message: unknown
  try {
    message = typeof input === 'string' ? JSON.parse(input) : input
  } catch {
    throw new InvalidContribution('Invalid enrichment JSON')
  }
  if (
    !isRecord(message) ||
    typeof message.id !== 'string' ||
    !message.id.trim() ||
    !Array.isArray(message.rows) ||
    message.rows.length === 0 ||
    (message.meta !== undefined && !isRecord(message.meta))
  ) {
    throw new InvalidContribution('Invalid enrichment message')
  }

  const indexes = new Set<number>()
  const rows = message.rows.map((row): IndexedRow => {
    if (!isRecord(row)) throw new InvalidContribution('Invalid BAL row')
    if (row.id_ban_commune !== undefined && typeof row.id_ban_commune !== 'string') {
      throw new InvalidContribution('Invalid district identifier')
    }
    const index = rowIndex(row.__balRowIndex)
    if (indexes.has(index)) throw new InvalidContribution('Duplicate BAL row index')
    indexes.add(index)
    return { ...row, __balRowIndex: index }
  })
  rows.sort((a, b) => a.__balRowIndex - b.__balRowIndex)
  // Les anciennes livraisons peuvent encore contenir cet horodatage de transport.
  const meta = Object.fromEntries(
    Object.entries(message.meta ?? {}).filter(([key]) => key !== 'orchestratedAt'),
  )
  return Object.keys(meta).length ? { id: message.id, rows, meta } : { id: message.id, rows }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export function contributionDigest(contribution: Contribution, sourceOnly = false): string {
  const hash = createHash('sha256')
  hash.update(canonical([contribution.id, contribution.meta]))
  for (const row of contribution.rows) hash.update(canonical(sourceOnly ? sourceRow(row) : row))
  return hash.digest('hex')
}

function fieldOwner(field: string): Enricher | undefined {
  if (field.startsWith('ban_enrich_beautified_')) return 'beautifier'
  if (
    field === 'ban_enrich_deprecated_cle_interop' ||
    field === 'ban_enrich_retained_cle_interop' ||
    field.startsWith('ban_enrich_legacy_deprecated_id_') ||
    field.startsWith('ban_enrich_ban_target_keys_')
  ) {
    return 'target-key'
  }
  if (field.startsWith('ban_enrich_old_district_')) return 'old-district'
  if (field === 'ban_enrich_postal') return 'postal-code'
  if (field === 'ban_enrich_administrative_context') return 'ban-district-admin'
}

function sourceRow(row: IndexedRow): IndexedRow {
  const values = Object.entries(row).filter(([field]) => fieldOwner(field) === undefined)
  return { ...Object.fromEntries(values), __balRowIndex: row.__balRowIndex }
}

export function fuseContributions(contributions: Record<Enricher, Contribution>): Contribution {
  const source = contributions.beautifier
  for (const name of expectedEnrichers) {
    const contribution = contributions[name]
    if (
      contribution.id !== source.id ||
      contribution.rows.length !== source.rows.length ||
      !isDeepStrictEqual(contribution.meta, source.meta)
    ) {
      throw new InvalidContribution('Contributions disagree on deposit metadata or row count')
    }
  }

  // La contribution administrative transporte le contexte une seule fois par commune.
  // Une ligne peut précéder celle qui le porte après tri par index.
  const contexts = new Map<string, unknown>()
  for (const row of contributions['ban-district-admin'].rows) {
    const context = row.ban_enrich_administrative_context
    if (!row.id_ban_commune || context === undefined) continue
    const id = row.id_ban_commune.toLowerCase()
    if (contexts.has(id) && !isDeepStrictEqual(contexts.get(id), context)) {
      throw new InvalidContribution('Conflicting administrative contexts')
    }
    contexts.set(id, context)
  }
  const rows = source.rows.map((row, index) => {
    const original = sourceRow(row)
    const result = { ...original }
    for (const name of expectedEnrichers) {
      const current = contributions[name].rows[index]
      if (name !== 'beautifier' && !isDeepStrictEqual(sourceRow(current), original)) {
        throw new InvalidContribution('Contributions disagree on source rows')
      }
      for (const [field, value] of Object.entries(current)) {
        if (fieldOwner(field) === name) result[field] = value
      }
    }
    // Le writer conserve ce contexte pour les lignes suivantes de la commune.
    const id = original.id_ban_commune?.toLowerCase()
    if (id) {
      const context = contexts.get(id)
      if (context !== undefined) {
        result.ban_enrich_administrative_context = context
        contexts.delete(id)
      } else {
        delete result.ban_enrich_administrative_context
      }
    }
    return result
  })

  return { ...source, rows }
}
