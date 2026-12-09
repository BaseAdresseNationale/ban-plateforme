import { normalize } from '@nivalis/normadresse'

import type { DataType, RawEntity } from '../types.js'
import { objectLabels } from './object-labels.js'

const record = (value: unknown): RawEntity =>
  value !== null && typeof value === 'object' ? (value as RawEntity) : {}
const optional = (key: string, value: unknown) =>
  value === null || value === undefined ? {} : { [key]: value }

export const postalCodeValues = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  return Array.isArray(value) ? value.flatMap(postalCodeValues) : []
}

/** Enrichments are selected from the current row, never from historical before/after states. */
export const objectMetadata = (type: DataType, current: RawEntity | null) => {
  const raw = record(current)
  const meta = record(raw.meta)
  const ban = record(meta.ban)
  const bal = record(meta.bal)
  const interop = record(meta.interop)
  const keys = {
    ...optional(
      'balProvidedKey',
      interop.balProvidedKey ?? bal.cleInterop ?? ban.DEPRECATED_cleInterop,
    ),
    ...optional(
      'banComputedKey',
      interop.banComputedKey ?? ban.cleInteropBAN ?? ban.DEPRECATED_cleInteropBAN,
    ),
    ...optional('legacyCsvId', interop.legacyCsvId),
  }
  const { label } = objectLabels(raw)
  const result = {
    labelAFNOR: label === null ? null : normalize(label.value),
    ...(Object.keys(keys).length ? { interop: keys } : {}),
  }
  if (type !== 'address') return result
  const poste = record(meta.laPoste)
  const routing = record(poste.libellesAcheminement ?? poste.libelleAcheminementWithPostalCodes)
  const codes = postalCodeValues(raw.postalCodes ?? poste.codePostal)
  return {
    ...result,
    cadastreParcelIds: postalCodeValues(
      meta.cadastreParcelIds ?? record(meta.dgfip).cadastre ?? record(meta.cadastre).ids,
    ),
    postalRouting: codes.map((postalCode) => ({
      postalCode,
      routingLabel:
        routing[postalCode] ?? (codes.length === 1 ? poste.libelleAcheminement : null) ?? null,
    })),
  }
}
