import { z } from 'zod'

// export const pgDateString = z.string().refine((dateStr) => !isNaN(Date.parse(dateStr)), { message: 'Invalid date string' }); // ISO 8601 date string in Postgres format
export const pgDateString = z
  .date()
  .refine((dateStr) => !Number.isNaN(dateStr.getTime()), { message: 'Invalid date string' }) // ISO 8601 date string in Postgres format

// ----------------
// Position types
// ----------------

const balPositionsEnum = [
  'entrée',
  'bâtiment',
  'cage d’escalier',
  'logement',
  'service technique',
  'délivrance postale',
  'parcelle',
  'segment',
  'autre',
] as const
const balPositionTypes = z.enum(balPositionsEnum)

const banPositionsEnum = [
  'entrance',
  'building',
  'staircase identifier',
  'unit identifier',
  'utility service',
  'postal delivery',
  'parcel',
  'segment',
  'other',
] as const
const banPositionTypes = z.enum(banPositionsEnum)

const balPositionsToBanPosition = balPositionsEnum.reduce(
  (acc, curr, index) => {
    acc[curr] = banPositionsEnum[index]
    return acc
  },
  {} as Record<(typeof balPositionsEnum)[number], (typeof banPositionsEnum)[number]>,
)

const transformBalPositionToBanPosition = (
  balPos: (typeof balPositionsEnum)[number],
): (typeof banPositionsEnum)[number] => balPositionsToBanPosition[balPos]

export const typePositionsSchema =
  balPositionTypes.transform(transformBalPositionToBanPosition) || banPositionTypes

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(jsonValueSchema),
  ]),
)

export const banGeometrySchema = z.object({
  type: z.string(), // e.g. 'Point'
  coordinates: z.array(z.coerce.number()),
  legalMapProjection: z
    .object({
      system: z.string().min(1),
      systemName: z.string().min(1).optional(),
      coordinates: z.array(z.coerce.number().finite()).length(2),
    })
    .optional(),
})

// -------------------------
// Common types and schemas
// -------------------------

export const banID = z.string().uuid() // UUID v4

/**
 * BanNumber type: integer >= 0
 * Can be provided as number or string (e.g. "12")
 * Empty string or invalid string will be treated as undefined
 * Other types will raise a validation error
 */
export const banNumber = z.preprocess((val) => {
  switch (typeof val) {
    case 'number':
      return val
    case 'string': {
      if (val.trim() === '') {
        return undefined
      }
      const parsed = parseInt(val, 10)
      if (!Number.isNaN(parsed)) {
        return parsed
      }
      break
    }
    case 'undefined': {
      return undefined
    }
    default: {
      return 'Invalid number'
    }
  }
}, z.number().int().min(0).optional())

export const label = z.object({
  isoCode: z.string(),
  value: z.string(),
})

// -------------
// Meta schemas
// -------------

export const metaCadastreSchema = z.object({
  ids: z.array(z.string()),
})

export const metaBalSchema = z.object({
  idRevision: z.string(),
  dateRevision: z.string(),
  codeAncienneCommune: z.string(),
  nomAncienneCommune: z.string(),
  isLieuDit: z.boolean(),
  cleInterop: z.string(),
  deprecatedID: z.string(),
})

export const metaIdfixSchema = z.object({
  hash: z.string(),
})

type PgDateStringType = z.infer<typeof pgDateString>
type BanIDType = z.infer<typeof banID>
type BanNumberType = z.infer<typeof banNumber>
type LabelType = z.infer<typeof label>

export type {
  BanIDType as BanID,
  BanNumberType as BanNumber,
  LabelType as Label,
  PgDateStringType as PgDateString,
}

/** Raw documents are validated by the persistence schemas before PostgreSQL writes. */
export interface BanObjects {
  districts: Record<string, Record<string, unknown>>
  commonToponyms: Record<string, Record<string, unknown>>
  addresses: Record<string, Record<string, unknown>>
}

declare global {
  // Helper types
  type PgDateString = PgDateStringType

  // BAN Generic Types
  type BanID = BanIDType
  type BanNumber = BanNumberType
  type Label = LabelType

  // BAN Meta Types
  type MetaBanBal = z.infer<typeof metaBalSchema>
  type MetaBanCadastre = z.infer<typeof metaCadastreSchema>
  type MetaBanIdFix = z.infer<typeof metaIdfixSchema>

  // Geometry Types
  type BanGeometry = z.infer<typeof banGeometrySchema>
}

// -----------------
// Legacy schemas
// -----------------

// import {object, string, number, array, boolean} from 'yup'

// export const banID = string().trim().uuid()
// --- export const banID = z.string().uuid(); // UUID v4

// export const labelSchema = object({
//   isoCode: string().trim().length(3).required(),
//   value: string().trim().required(),
// }).noUnknown()
export const labelSchema = label

// export const geometrySchema = object({
//   type: string().trim().matches(/^Point$/).required(),
//   coordinates: array().length(2).of(number()).required(),
// }).noUnknown()
export const geometrySchema = banGeometrySchema

// export const cadastreSchema = object({
//   ids: array().of(string().trim())
// }).noUnknown()
export const cadastreSchema = metaCadastreSchema

// export const balSchema = object({
//   idRevision: string().trim(),
//   dateRevision: string().trim(),
//   codeAncienneCommune: string().trim(),
//   nomAncienneCommune: string().trim(),
//   isLieuDit: boolean(),
//   cleInterop: string().trim(),
//   deprecatedID: string().trim(),
// }).noUnknown()
export const balSchema = metaBalSchema

// export const idfixSchema = object({
//   hash: string().trim(),
// }).noUnknown()
export const idfixSchema = metaIdfixSchema

export type {
  LocalBanID as BanID,
  LocalBanNumber as BanNumber,
  LocalLabel as Label,
  LocalPgDateString as PgDateString,
}
