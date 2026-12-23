import { createHmac } from 'node:crypto'

import { getBalObjectIds, hasCompleteBanIds, isToponymWithoutAddress } from '@ban/shared-lib'

import { InvalidTargetKeyInput } from './errors.js'

export interface LegacyDeprecatedRow extends Record<string, unknown> {
  ban_enrich_legacy_deprecated_id_district?: string
  ban_enrich_legacy_deprecated_id_toponym?: string
  ban_enrich_legacy_deprecated_id_address?: string
}

/** BAN/ID-Fix's historical six-character HMAC fallback, extended to successive collisions. */
const historicalCollisionCode = (identity: string, attempt: number): string =>
  createHmac('sha256', 'ban')
    .update(attempt === 0 ? identity : `${identity}:${attempt}`)
    .digest('hex')
    .slice(0, 6)

/** BAL-local deprecated lookup IDs; this does not reserve or alter any interop/target key. */
export const assignLegacyDeprecatedIds = (
  rows: Record<string, unknown>[],
  collisionCode = historicalCollisionCode,
  standaloneToponyms: ReadonlyMap<string, string> = new Map(),
): LegacyDeprecatedRow[] => {
  const isWithIds = hasCompleteBanIds(rows)
  const owners = new Map<string, string>()
  const assigned = new Map<string, string>()
  const select = (kind: string, identity: string, candidate: string): string => {
    const object = `${kind}:${identity}`
    const previous = assigned.get(object)
    if (previous !== undefined) return previous
    let selected = candidate
    for (let attempt = 0; owners.has(selected) && owners.get(selected) !== object; attempt++) {
      if (kind === 'district' || attempt >= 64) throw new InvalidTargetKeyInput()
      const code = collisionCode(identity, attempt)
      if (!/^[a-z0-9]{6}$/.test(code)) throw new InvalidTargetKeyInput()
      const parts = candidate.split('_')
      parts[1] = code
      selected = parts.join('_')
    }
    // Un code de collision à six caractères peut remplacer un code de voie à quatre.
    if (selected.length > 512) throw new InvalidTargetKeyInput()
    owners.set(selected, object)
    assigned.set(object, selected)
    return selected
  }
  const unkeyed: [string, LegacyDeprecatedRow][] = []
  const result = rows.map((row): LegacyDeprecatedRow => {
    // La casse du COG ne distingue pas deux objets sans UUID dans une même BAL.
    const cog = row.commune_insee
    const identityRow =
      !isWithIds && typeof cog === 'string' && cog !== cog.toUpperCase()
        ? { ...row, commune_insee: cog.toUpperCase() }
        : row
    const ids = getBalObjectIds(identityRow, isWithIds)
    const interop = row.ban_enrich_retained_cle_interop
    if (
      (interop === undefined && String(row.numero ?? '').trim() && !isToponymWithoutAddress(row)) ||
      (interop !== undefined && (typeof interop !== 'string' || interop.split('_').length < 3))
    ) {
      throw new InvalidTargetKeyInput()
    }
    const source: LegacyDeprecatedRow = { ...row }
    delete source.ban_enrich_legacy_deprecated_id_district
    delete source.ban_enrich_legacy_deprecated_id_toponym
    delete source.ban_enrich_legacy_deprecated_id_address
    if (ids.idDistrict) {
      source.ban_enrich_legacy_deprecated_id_district = select(
        'district',
        ids.idDistrict,
        String(row.commune_insee).toLowerCase(),
      )
    }
    if (typeof interop === 'string') {
      if (ids.idCommonToponym) {
        source.ban_enrich_legacy_deprecated_id_toponym = select(
          'toponym',
          ids.idCommonToponym,
          interop.split('_').slice(0, 2).join('_'),
        )
      }
      if (ids.idAddress) {
        source.ban_enrich_legacy_deprecated_id_address = select('address', ids.idAddress, interop)
      }
    } else if (ids.idCommonToponym) {
      unkeyed.push([ids.idCommonToponym, source])
    }
    return source
  })
  for (const [id, alias] of standaloneToponyms) select('toponym', id, alias)
  // Le writer peut retenir une ligne sans clé, avant ou après une adresse du même toponyme.
  for (const [id, row] of unkeyed) {
    const alias = assigned.get(`toponym:${id}`)
    if (alias) row.ban_enrich_legacy_deprecated_id_toponym = alias
  }
  return result
}
