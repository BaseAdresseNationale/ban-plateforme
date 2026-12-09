import type { DataType, NdjsonHeader, RawEntity } from '../types.js'
import { objectCoordinates, objectPositions } from './object-coordinates.js'
import { objectLabels } from './object-labels.js'
import { postalCodeValues } from './object-metadata.js'

const asRecord = (value: unknown): RawEntity =>
  value && typeof value === 'object' ? (value as RawEntity) : {}

const optional = (key: string, value: unknown) =>
  value === null || value === undefined ? {} : { [key]: value }

/** Serializes an entity according to the FULL/DIFF v0.4 contract. */
export const toBanStandardEntity = (header: NdjsonHeader, rawValue: RawEntity): RawEntity => {
  const raw = asRecord(rawValue)
  const rawMeta = asRecord(raw.meta)
  const insee = asRecord(rawMeta.insee)
  const headerMeta = asRecord(header.meta)
  const headerInsee = asRecord(headerMeta.insee)
  const labels = objectLabels(raw)
  if (header.type !== 'address' && labels.label === null)
    throw new Error(`No populated label for ${header.type} ${raw.id ?? '(missing id)'}`)
  const source =
    typeof rawMeta.source === 'string'
      ? rawMeta.source
      : Array.isArray(raw.sources) && typeof raw.sources[0] === 'string'
        ? raw.sources[0]
        : 'assemblage'
  const base = {
    id: raw.id,
    ...labels,
    // Preserve explicit activity when the input is already normalized.
    status:
      raw.isActive === false ||
      ((raw.isActive === null || raw.isActive === undefined) && raw.status === 'disabled')
        ? 'disabled'
        : 'active',
    updatedAt: raw.updatedAt ?? raw.updateDate ?? null,
    integratedAt: raw.integratedAt ?? null,
    meta: {
      insee: { cog: insee.cog ?? headerInsee.cog },
      source,
    },
    ...optional('historicalDistrictID', raw.historicalDistrictID),
    ...optional('historicalInseeCode', raw.historicalInseeCode),
  }

  if (header.type === 'district') return base
  if (header.type === 'toponym')
    return {
      ...base,
      districtID: raw.districtID,
      coordinates: objectCoordinates(raw.coordinates ?? raw.geometry),
    }

  return {
    ...base,
    districtID: raw.districtID,
    mainToponymID: raw.mainToponymID ?? raw.mainCommonToponymID,
    secondaryToponymIDs: raw.secondaryToponymIDs ?? raw.secondaryCommonToponymIDs ?? [],
    ...optional('number', raw.number),
    ...optional('suffix', raw.suffix === '' ? null : raw.suffix),
    certified: raw.certified === true,
    positions: objectPositions(raw.positions),
    postalCodes: postalCodeValues(raw.postalCodes ?? asRecord(rawMeta.laPoste).codePostal),
  }
}

export const banStandardFormatters = Object.fromEntries(
  (['district', 'toponym', 'address'] as DataType[]).map((type) => [
    type,
    {
      converter: toBanStandardEntity,
      formater: (_header: NdjsonHeader, raw: RawEntity) => raw,
      excludedKeysOfCompare: ['updatedAt'],
    },
  ]),
)
