import type { BalRow } from '@ban/rabbitmq'

export function getDeprecatedInteropKey(row: BalRow, normalizedSuffix: string) {
  if (row.commune_insee && row.id_voie && row.numero) {
    return `${row.commune_insee}_${row.id_voie}_${row.numero}${normalizedSuffix}`
  }
  return row.cle_interop || undefined
}
