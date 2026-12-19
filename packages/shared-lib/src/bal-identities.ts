import { canonicalBanUuid } from './ban-uuid.js'

export { canonicalBanUuid } from './ban-uuid.js'

/** Existing BAL grouping used by the writer; interop keys are never object identities. */
export const EMPTY_TOPONYM_BAL_IDENTIFIER = 99_999

export interface BalObjectIds {
  idDistrict?: string
  idCommonToponym?: string
  idAddress?: string
}

export const isToponymWithoutAddress = (row: Record<string, unknown>): boolean => {
  const number = String(row.numero ?? '')
  // Conserver l’interprétation du marqueur utilisée par le mapper BAL.
  return (
    Number.parseInt(number, /^\s*[+-]?0x/i.test(number) ? 16 : 10) === EMPTY_TOPONYM_BAL_IDENTIFIER
  )
}

export const hasCompleteBanIds = (rows: Record<string, unknown>[]): boolean =>
  rows.every(
    (row) =>
      Boolean(row.id_ban_commune && row.id_ban_toponyme) &&
      (!String(row.numero ?? '').trim() ||
        isToponymWithoutAddress(row) ||
        Boolean(row.id_ban_adresse)),
  )

const standardizeLabel = (label: string): string =>
  label
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_')

/** Keep the historical, explicit no-UUID mode, including its unstable synthetic identities. */
export const getBalObjectIds = (
  row: Record<string, unknown>,
  isWithIds = true,
  roadLabel = row.voie_nom,
): BalObjectIds => {
  const ids: BalObjectIds = {}
  if (isWithIds) {
    if (row.id_ban_commune) ids.idDistrict = canonicalBanUuid(String(row.id_ban_commune))
    if (row.id_ban_toponyme) ids.idCommonToponym = canonicalBanUuid(String(row.id_ban_toponyme))
    if (row.id_ban_adresse && !isToponymWithoutAddress(row)) {
      ids.idAddress = canonicalBanUuid(String(row.id_ban_adresse))
    }
    return ids
  }
  const cog = typeof row.commune_insee === 'string' ? row.commune_insee.trim() : undefined
  if (cog) ids.idDistrict = `no-id-district--${cog}`
  if (roadLabel) {
    ids.idCommonToponym = `no-id-toponym--${cog || undefined}--${standardizeLabel(String(roadLabel))}`
  }
  const number = String(row.numero ?? '').trim()
  if ((number || row.id_ban_adresse) && !isToponymWithoutAddress(row)) {
    ids.idAddress = `no-id-address--${cog || undefined}--${ids.idCommonToponym?.split('--')?.[2] || 'unknown'}--${number || `sans-numero-${row.id_ban_adresse}`}${row.suffixe ? `-${row.suffixe}` : ''}`
  }
  return ids
}
