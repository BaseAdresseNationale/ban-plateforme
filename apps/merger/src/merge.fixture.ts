import { InvalidEnrichment, sourceHash } from '@ban/shared-lib'

import type { EnrichedBal, Enricher, EnrichmentStore } from './merge.js'
import { contributionHash, contributionRows, metadataHash } from './merge.js'

export const message = (
  extra: Record<string, unknown> = {},
  meta: Record<string, unknown> = {},
): EnrichedBal => {
  const id = 'synthetic-merger',
    district = '00000000-0000-4000-8000-000000000001'
  const reference = {
    name: '@etalab/decoupage-administratif',
    version: '0.0.0',
    millesime: '2026',
    files: Object.fromEntries(
      ['communes', 'departements', 'regions'].map((name) => [
        name,
        { url: `https://example.invalid/${name}.json`, sha256: 'a'.repeat(64) },
      ]),
    ),
  }
  const rows = [
    {
      __balRowIndex: 0,
      id_ban_commune: district,
      id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
      id_ban_adresse: '00000000-0000-4000-8000-000000000003',
      commune_insee: '96001',
      voie_nom: 'Voie fictive',
      numero: 12,
      ban_enrich_beautified_suffixe: '',
      ban_enrich_beautified_labels_voie_nom: [{ isoCode: 'fra', value: 'Voie fictive' }],
      ban_enrich_beautified_labels_commune_nom: [],
      ban_enrich_beautified_labels_lieudit_complement_nom: [],
      ban_enrich_retained_cle_interop: '96001_a001_00012',
      ban_enrich_legacy_deprecated_id_address: '96001_a001_00012',
      ban_enrich_legacy_deprecated_id_toponym: '96001_a001',
      ban_enrich_legacy_deprecated_id_district: '96001',
      ban_enrich_ban_target_keys_address: ['synthetic-address'],
      ban_enrich_ban_target_keys_toponym: ['synthetic-toponym'],
      ban_enrich_ban_target_keys_district: ['synthetic-district'],
      ban_enrich_postal: { status: 'matched', codes: ['96001'], labels: { '96001': 'FICTIF' } },
      ban_enrich_administrative_context: {
        districtId: district,
        sourceCog: '96001',
        revision: 1,
        contentHash: 'a'.repeat(64),
        reference,
        context: { code: '96001', name: 'Commune fictive', type: 'commune' },
      },
      ...extra,
    },
  ]
  return {
    id,
    rows,
    meta: { filename: 'synthetic.csv', ...meta, enrichmentSourceHash: sourceHash(id, rows) },
  }
}
export const memoryStore = () => {
  const entries = new Map<
    string,
    {
      status: string
      owner?: string
      metaHash: string
      sourceHash: unknown
      contributions: Map<Enricher, EnrichedBal>
    }
  >()
  const store: EnrichmentStore = {
    async put(input, service) {
      const entry = entries.get(input.id) ?? {
        status: 'pending',
        metaHash: metadataHash(input.meta),
        sourceHash: input.meta.enrichmentSourceHash,
        contributions: new Map(),
      }
      if (
        entry.metaHash !== metadataHash(input.meta) ||
        entry.sourceHash !== input.meta.enrichmentSourceHash
      )
        throw new InvalidEnrichment()
      const previous = entry.contributions.get(service)
      if (previous && contributionHash(previous, service) !== contributionHash(input, service))
        throw new InvalidEnrichment()
      entry.contributions.set(service, { ...input, rows: contributionRows(input, service) })
      entries.set(input.id, entry)
    },
    async contributions(id) {
      return [...(entries.get(id)?.contributions ?? [])].map(([service, input]) => ({
        service,
        input,
      }))
    },
    async claim(id, owner) {
      const entry = entries.get(id)
      if (!entry) throw new Error()
      if (entry.status === 'published') return 'published'
      if (entry.status === 'publishing') return 'busy'
      entry.status = 'publishing'
      entry.owner = owner
      return 'claimed'
    },
    async published(id, owner) {
      const entry = entries.get(id)
      if (!entry || entry.owner !== owner) return false
      entry.status = 'published'
      return true
    },
    async release(id, owner) {
      const entry = entries.get(id)
      if (entry?.owner === owner) entry.status = 'pending'
    },
  }
  return {
    store,
    pendingCount: () =>
      [...entries.values()].filter((entry) => entry.status !== 'published').length,
  }
}
