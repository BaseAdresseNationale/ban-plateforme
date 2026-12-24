/** Synthetic fixture shared only by the explicit lookup contract/integration tests. */
import type { AdministrativeContext, ReadyBal } from '../contracts.js'
import { requiredEnrichers, sourceHash } from '../contracts.js'

export const fixtureIds = [1, 2, 3, 4, 5].map(
  (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
)
export const fixtureAdmin: AdministrativeContext = {
  districtId: fixtureIds[0],
  sourceCog: '96001',
  reference: {
    name: '@etalab/decoupage-administratif',
    version: '0.0.0',
    millesime: '2026',
    files: Object.fromEntries(
      ['communes', 'departements', 'regions'].map((name) => [
        name,
        { url: `https://example.invalid/synthetic/${name}.json`, sha256: 'a'.repeat(64) },
      ]),
    ) as AdministrativeContext['reference']['files'],
  },
  contentHash: 'a'.repeat(64),
  revision: 1,
  context: {
    code: '96001',
    name: 'Commune fictive',
    type: 'commune',
    department: { code: '96', name: 'Département fictif' },
    region: { code: '99', name: 'Région fictive' },
    population: 42,
  },
}
export const fixtureRow = (extra: Record<string, unknown> = {}) => ({
  __balRowIndex: 0,
  id_ban_commune: fixtureIds[0],
  id_ban_toponyme: fixtureIds[1],
  id_ban_adresse: fixtureIds[2],
  commune_insee: '96001',
  commune_nom: 'Commune fictive',
  voie_nom: 'Voie fictive',
  numero: 12,
  long: 3,
  lat: 46.5,
  position: 'entrée',
  date_der_maj: '2026-01-02',
  certification_commune: '1',
  cle_interop: '96001_a001_00012',
  ban_enrich_retained_cle_interop: '96001_a001_00012',
  ban_enrich_legacy_deprecated_id_district: '96001',
  ban_enrich_legacy_deprecated_id_toponym: '96001_a001',
  ban_enrich_legacy_deprecated_id_address: '96001_a001_00012',
  ban_enrich_postal: { status: 'matched', codes: ['96001'], labels: { '96001': 'FICTIF' } },
  ban_enrich_administrative_context: fixtureAdmin,
  ...extra,
})
export const fixtureBal = (
  rows: Record<string, unknown>[] = [fixtureRow()],
  id = 'synthetic-lookup',
): ReadyBal => ({
  id,
  rows,
  meta: { idRevision: 'synthetic-revision', dateRevision: '2026-01-03' },
  enrichment: { sourceHash: sourceHash(id, rows), completed: [...requiredEnrichers] },
})
