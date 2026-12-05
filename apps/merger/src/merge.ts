import { randomUUID } from 'node:crypto'

import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import type { ReadyBal, RequiredEnricher } from '@ban/shared-lib'
import {
  InvalidEnrichment,
  hash,
  ownsField,
  record,
  requiredEnrichers,
  sourceHash,
  sourceRows,
} from '@ban/shared-lib'

export { InvalidEnrichment, requiredEnrichers }
export type Enricher = RequiredEnricher
export interface EnrichedBal {
  id: string
  rows: (Record<string, unknown> & { __balRowIndex: number })[]
  meta: Record<string, unknown>
}
export interface EnrichmentStore {
  put(input: EnrichedBal, service: Enricher): Promise<void>
  contributions(id: string): Promise<{ service: Enricher; input: EnrichedBal }[]>
  claim(id: string, owner: string): Promise<'claimed' | 'published' | 'busy'>
  published(id: string, owner: string): Promise<boolean>
  release(id: string, owner: string): Promise<void>
}
const labels = (value: unknown) =>
  Array.isArray(value) &&
  value.every(
    (label) =>
      record(label) &&
      typeof label.isoCode === 'string' &&
      label.isoCode.length > 0 &&
      typeof label.value === 'string' &&
      label.value.length > 0,
  )
const strings = (value: unknown) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => typeof item === 'string' && item.length > 0)
export const parseEnrichment = (content: unknown, service: string): EnrichedBal => {
  let input = content
  try {
    if (typeof input === 'string') input = JSON.parse(input)
  } catch {
    throw new InvalidEnrichment()
  }
  if (
    !record(input) ||
    typeof input.id !== 'string' ||
    !/^[\w.-]{1,128}$/.test(input.id) ||
    !Array.isArray(input.rows) ||
    !input.rows.length ||
    input.rows.length > 100_000 ||
    !record(input.meta) ||
    !requiredEnrichers.includes(service as Enricher) ||
    !input.rows.every(record)
  )
    throw new InvalidEnrichment()
  const indexes = new Set<number>()
  for (const row of input.rows) {
    if (
      !Number.isSafeInteger(row.__balRowIndex) ||
      Number(row.__balRowIndex) < 0 ||
      indexes.has(Number(row.__balRowIndex))
    )
      throw new InvalidEnrichment()
    indexes.add(Number(row.__balRowIndex))
    if (
      service === 'beautifier' &&
      (!labels(row.ban_enrich_beautified_labels_voie_nom) ||
        !(row.ban_enrich_beautified_labels_voie_nom as unknown[]).length ||
        !labels(row.ban_enrich_beautified_labels_commune_nom) ||
        !labels(row.ban_enrich_beautified_labels_lieudit_complement_nom) ||
        typeof row.ban_enrich_beautified_suffixe !== 'string')
    )
      throw new InvalidEnrichment()
    if (
      service === 'target-key' &&
      (!strings(row.ban_enrich_ban_target_keys_address) ||
        !strings(row.ban_enrich_ban_target_keys_toponym) ||
        !strings(row.ban_enrich_ban_target_keys_district) ||
        typeof row.ban_enrich_retained_cle_interop !== 'string' ||
        typeof row.ban_enrich_legacy_deprecated_id_toponym !== 'string' ||
        typeof row.ban_enrich_legacy_deprecated_id_district !== 'string' ||
        (Number(row.numero) !== 99999 &&
          typeof row.ban_enrich_legacy_deprecated_id_address !== 'string'))
    )
      throw new InvalidEnrichment()
    if (
      service === 'old-district' &&
      ['ban_enrich_old_district_code', 'ban_enrich_old_district_name'].some(
        (key) => row[key] !== undefined && row[key] !== null && typeof row[key] !== 'string',
      )
    )
      throw new InvalidEnrichment()
    if (service === 'postal-code') {
      const postal = row.ban_enrich_postal
      if (
        !record(postal) ||
        !['matched', 'not-found', 'ambiguous'].includes(String(postal.status)) ||
        !Array.isArray(postal.codes) ||
        !postal.codes.every((code) => typeof code === 'string' && /^\d{5}$/.test(code)) ||
        !record(postal.labels) ||
        (postal.status === 'matched' ? !postal.codes.length : postal.codes.length !== 0) ||
        Object.entries(postal.labels).some(
          ([code, label]) =>
            !(postal.codes as string[]).includes(code) || typeof label !== 'string',
        )
      )
        throw new InvalidEnrichment()
    }
    if (service === 'ban-district-admin') {
      try {
        const admin = parseAdministrativeContextUpdate(row.ban_enrich_administrative_context)
        if (admin.districtId !== row.id_ban_commune || admin.sourceCog !== row.commune_insee)
          throw new Error()
      } catch {
        throw new InvalidEnrichment()
      }
    }
  }
  if (input.meta.enrichmentSourceHash !== sourceHash(input.id, input.rows))
    throw new InvalidEnrichment()
  return input as unknown as EnrichedBal
}
export const contributionRows = (input: EnrichedBal, service: Enricher) => {
  const base = sourceRows(input.rows)
  return input.rows.map((row, index) => {
    const owned = Object.fromEntries(Object.entries(row).filter(([key]) => ownsField(service, key)))
    return { ...base[index], ...owned, __balRowIndex: row.__balRowIndex }
  })
}
export const contributionHash = (input: EnrichedBal, service: Enricher) =>
  hash({
    sourceHash: input.meta.enrichmentSourceHash,
    rows: contributionRows(input, service),
  })
export const metadataHash = (meta: Record<string, unknown>) => {
  const { orchestratedAt: _, ...base } = meta
  return hash(base)
}
export const assembleEnrichments = (
  contributions: { service: Enricher; input: EnrichedBal }[],
): ReadyBal => {
  const first = contributions[0]?.input
  if (
    !first ||
    !requiredEnrichers.every((service) => contributions.some((item) => item.service === service))
  )
    throw new InvalidEnrichment()
  const base = sourceRows(first.rows)
  for (const contribution of contributions) {
    parseEnrichment(contribution.input, contribution.service)
    if (
      contribution.input.id !== first.id ||
      metadataHash(contribution.input.meta) !== metadataHash(first.meta) ||
      hash(sourceRows(contribution.input.rows)) !== hash(base)
    )
      throw new InvalidEnrichment()
  }
  const rows = base.map((row) => ({ ...row }))
  for (const { service, input } of contributions)
    for (const [index, row] of input.rows.entries()) {
      Object.assign(
        rows[index],
        Object.fromEntries(Object.entries(row).filter(([key]) => ownsField(service, key))),
      )
    }
  return {
    id: first.id,
    meta: first.meta,
    rows,
    enrichment: { sourceHash: sourceHash(first.id, rows), completed: [...requiredEnrichers] },
  }
}
/** Durable state is mandatory. Early ACKs follow persisted contributions, final ACK follows broker confirmation. */
export const createEnrichmentMerger = (
  publish: (message: ReadyBal) => Promise<void>,
  store: EnrichmentStore,
) => ({
  async accept(content: unknown, service: string) {
    const input = parseEnrichment(content, service),
      owner = randomUUID()
    await store.put(input, service as Enricher)
    const contributions = await store.contributions(input.id)
    if (!requiredEnrichers.every((name) => contributions.some((item) => item.service === name)))
      return false
    const claim = await store.claim(input.id, owner)
    if (claim === 'published') return true
    if (claim === 'busy') throw new Error('Enrichment publication is already in progress')
    try {
      await publish(assembleEnrichments(contributions))
      if (!(await store.published(input.id, owner)))
        throw new Error('Enrichment publication lease changed')
      return true
    } catch (error) {
      await store.release(input.id, owner).catch(() => {})
      throw error
    }
  },
})
