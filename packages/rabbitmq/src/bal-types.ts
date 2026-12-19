/** CSV cells and Papa Parse's extra-field arrays; dynamic typing stays disabled. */
export type BalCsvRow = Record<string, string | string[]>

export const balEnrichers = [
  'beautifier',
  'target-key',
  'old-district',
  'postal-code',
  'ban-district-admin',
] as const

/** Fields consumed by the BAL pipeline; additional enrichment fields remain unknown. */
export interface BalRow extends Record<string, unknown> {
  __balRowIndex?: number | string
  ban_categorie?: string
  ban_enrich_ban_target_keys_address?: string[]
  ban_enrich_ban_target_keys_district?: string[]
  ban_enrich_ban_target_keys_toponym?: string[]
  ban_enrich_code_fantoir?: string
  ban_enrich_code_postal?: string
  ban_enrich_deprecated_cle_interop?: string
  ban_enrich_hash_id_fix?: string
  ban_enrich_is_main_cog?: boolean | string
  ban_enrich_main_cog?: string
  ban_enrich_old_district_code?: string
  ban_enrich_old_district_name?: string
  ban_source_nom_voie?: string
  ban_source_source_position?: string
  cad_parcelles?: string
  cadastre_parcelles?: string
  certification_commune?: boolean | number | string
  cle_interop?: string
  code_departement?: string
  commune_insee?: string
  date_der_maj?: string
  id?: string
  id_ban_adresse?: string
  id_ban_commune?: string
  id_ban_toponyme?: string
  id_ban_toponymes_secondaires?: string
  id_voie?: string
  lat?: number | string
  lieudit_complement_nom?: string
  long?: number | string
  numero?: number | string
  position?: string
  slug?: string
  source?: string
  suffixe?: string
  voie_nom?: string
  x?: number | string
  y?: number | string
}

export interface BalMessage extends Record<string, unknown> {
  id: string
  rows: BalRow[]
  meta?: Record<string, unknown>
}
