/** Existing BAL grouping used by the writer; interop keys are never object identities. */
export const EMPTY_TOPONYM_BAL_IDENTIFIER = 99_999

/** Canonical UUID spelling used by historical ID-Fix; other identifiers remain untouched. */
export const canonicalBanUuid = (value: string): string =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : value

export interface BalObjectIds {
  idDistrict?: string
  idCommonToponym?: string
  idAddress?: string
}

export const hasCompleteBanIds = (rows: Record<string, unknown>[]): boolean =>
  rows.every(
    (row) =>
      Boolean(row.id_ban_commune && row.id_ban_toponyme) &&
      (row.numero === undefined ||
        row.numero === null ||
        row.numero === '' ||
        Number(row.numero) === EMPTY_TOPONYM_BAL_IDENTIFIER ||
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
export const getBalObjectIds = (row: Record<string, unknown>, isWithIds = true): BalObjectIds => {
  const ids: BalObjectIds = {}
  if (isWithIds) {
    if (row.id_ban_commune) ids.idDistrict = canonicalBanUuid(String(row.id_ban_commune))
    if (row.id_ban_toponyme) ids.idCommonToponym = canonicalBanUuid(String(row.id_ban_toponyme))
    if (row.id_ban_adresse && Number(row.numero) !== EMPTY_TOPONYM_BAL_IDENTIFIER) {
      ids.idAddress = canonicalBanUuid(String(row.id_ban_adresse))
    }
    return ids
  }
  if (row.commune_insee) ids.idDistrict = `no-id-district--${row.commune_insee}`
  if (row.voie_nom) {
    ids.idCommonToponym = `no-id-toponym--${ids.idDistrict?.split('--')[1]}--${standardizeLabel(String(row.voie_nom))}`
  }
  if (
    row.numero &&
    Number.parseInt(String(row.numero), /^\s*[+-]?0x/i.test(String(row.numero)) ? 16 : 10) !==
      EMPTY_TOPONYM_BAL_IDENTIFIER
  ) {
    ids.idAddress = `no-id-address--${ids.idDistrict?.split('--')[1]}--${ids.idCommonToponym?.split('--')?.[2] || 'unknown'}--${row.numero}${row.suffixe ? `-${row.suffixe}` : ''}`
  }
  return ids
}
