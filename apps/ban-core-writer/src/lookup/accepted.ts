import type { BalMessage, BalRow } from '@ban/rabbitmq'
import { canonicalBanUuid } from '@ban/shared-lib'

import { type ReadyBal, requiredEnrichers, sourceHash } from './contracts.js'

/** Lookup V1 ne représente que les communes dont toutes les lignes sont projetables. */
export function acceptedLookupMessage(message: BalMessage, rank: string): ReadyBal | undefined {
  const communes = new Map<string, BalRow[]>()
  for (const row of message.rows) {
    if (!row.id_ban_commune) continue
    const id = canonicalBanUuid(row.id_ban_commune)
    const group = communes.get(id) ?? []
    group.push(row)
    communes.set(id, group)
  }
  const rows = [...communes].flatMap(([districtId, group]) => {
    if (
      group.some(
        (row) =>
          !row.ban_enrich_administrative_context ||
          row.numero === undefined ||
          String(row.numero).trim() === '',
      )
    )
      return []
    return group.map((row) => ({
      ...row,
      commune_insee: row.commune_insee?.trim(),
      id_ban_commune: districtId,
      id_ban_toponyme: row.id_ban_toponyme ? canonicalBanUuid(row.id_ban_toponyme) : undefined,
      id_ban_adresse: row.id_ban_adresse ? canonicalBanUuid(row.id_ban_adresse) : undefined,
    }))
  })
  if (!rows.length) return undefined

  const canonicalRank = Number(rank)
  if (!Number.isSafeInteger(canonicalRank) || canonicalRank < 1) {
    throw new Error('Canonical deposit rank cannot be represented in Lookup V1')
  }
  return {
    id: message.id,
    canonicalRank,
    rows,
    meta: message.meta ?? {},
    enrichment: { sourceHash: sourceHash(message.id, rows), completed: [...requiredEnrichers] },
  }
}
