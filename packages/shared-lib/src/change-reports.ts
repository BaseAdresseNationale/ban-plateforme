import { z } from 'zod'

export const reportTypes = ['district', 'toponym', 'address'] as const
export const reportStatuses = ['pending', 'obsolete', 'conflict'] as const
export type ReportType = (typeof reportTypes)[number]
export type ReportStatus = (typeof reportStatuses)[number]
export type ReportOperation = 'create' | 'update' | 'disable'
export type Entity = Record<string, unknown>

export const reportLimits = { bytes: 20 * 1024 * 1024, rows: 100_000, batch: 1_000 } as const
export const reportFields: Record<ReportType, readonly string[]> = {
  district: [
    'labels',
    'labelChanges',
    'updatedAt',
    'inseeCode',
    'historicalDistrictID',
    'historicalInseeCode',
  ],
  toponym: [
    'labels',
    'labelChanges',
    'updatedAt',
    'districtID',
    'geometry',
    'historicalDistrictID',
    'historicalInseeCode',
  ],
  address: [
    'labels',
    'labelChanges',
    'districtID',
    'mainToponymID',
    'secondaryToponymIDs',
    'number',
    'suffix',
    'certified',
    'positions',
    'postalCodes',
    'historicalDistrictID',
    'historicalInseeCode',
    'updatedAt',
  ],
}

export const reportUuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    'Expected a UUIDv4',
  )
  .transform((value) => value.toLowerCase())
const label = z
  .object({ isoCode: z.string().min(2).max(35), value: z.string().min(1).max(512) })
  .strict()
const point = z
  .object({
    type: z.literal('Point'),
    coordinates: z.tuple([
      z.number().finite().min(-180).max(180),
      z.number().finite().min(-90).max(90),
    ]),
  })
  .strict()
export const positionSchema = z
  .object({
    type: z.enum([
      'entrance',
      'building',
      'staircase identifier',
      'unit identifier',
      'utility service',
      'postal delivery',
      'parcel',
      'segment',
      'other',
    ]),
    geometry: point,
  })
  .strict()
const nullableUuid = reportUuid.nullable()
const fields = z
  .object({
    updatedAt: z
      .string()
      .datetime({ offset: true })
      .transform((value) => new Date(value).toISOString())
      .optional(),
    labels: z.array(label).max(100).optional(),
    labelChanges: z
      .record(z.string().min(2).max(35), z.string().min(1).max(512).nullable())
      .refine((value) => Object.keys(value).length <= 100)
      .optional(),
    inseeCode: z
      .string()
      .regex(/^[0-9A-Z]{5}$/)
      .optional(),
    districtID: reportUuid.optional(),
    mainToponymID: reportUuid.optional(),
    secondaryToponymIDs: z.array(reportUuid).max(100).optional(),
    number: z.number().int().positive().max(2147483647).optional(),
    suffix: z.string().max(255).nullable().optional(),
    certified: z.boolean().optional(),
    positions: z.array(positionSchema).min(1).max(1000).optional(),
    geometry: point.nullable().optional(),
    postalCodes: z
      .array(z.string().regex(/^\d{5}$/))
      .max(1)
      .optional(),
    historicalDistrictID: nullableUuid.optional(),
    historicalInseeCode: z
      .string()
      .regex(/^[0-9A-Z]{5}$/)
      .nullable()
      .optional(),
  })
  .strict()

export const reportSubmissionSchema = z
  .object({
    type: z.enum(reportTypes),
    operation: z.enum(['create', 'update', 'disable']),
    targetId: reportUuid,
    districtId: reportUuid,
    externalRef: z.string().min(1).max(255).optional(),
    author: z.string().max(1024).optional(),
    reportedAt: z.string().datetime({ offset: true }).optional(),
    changes: fields.default({}),
    positionMode: z.enum(['main', 'all']).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.type === 'district' && value.targetId !== value.districtId) {
      ctx.addIssue({
        code: 'custom',
        path: ['districtId'],
        message: 'A district report targets its recipient',
      })
    }
    if (value.changes.labels && value.changes.labelChanges) {
      ctx.addIssue({ code: 'custom', path: ['changes'], message: 'Choose labels or labelChanges' })
    }
    for (const key of Object.keys(value.changes)) {
      if (!reportFields[value.type].includes(key)) {
        ctx.addIssue({ code: 'custom', path: ['changes', key], message: 'Field is not applicable' })
      }
    }
    if (value.operation === 'disable' && Object.keys(value.changes).length) {
      ctx.addIssue({
        code: 'custom',
        path: ['changes'],
        message: 'Disable only carries identifiers',
      })
    }
    if (value.operation !== 'disable' && !Object.keys(value.changes).length) {
      ctx.addIssue({ code: 'custom', path: ['changes'], message: 'Empty proposal' })
    }
    if (value.type !== 'address' && value.positionMode) {
      ctx.addIssue({
        code: 'custom',
        path: ['positionMode'],
        message: 'Only addresses have positions',
      })
    }
    if (
      value.changes.positions &&
      value.positionMode === 'main' &&
      value.changes.positions.length !== 1
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['positionMode'],
        message: 'Main mode needs one position',
      })
    }
    if (value.changes.positions?.length === 1 && value.positionMode === 'all') {
      ctx.addIssue({
        code: 'custom',
        path: ['positionMode'],
        message: 'A single position changes the main one',
      })
    }
    if (value.positionMode && !value.changes.positions) {
      ctx.addIssue({
        code: 'custom',
        path: ['positionMode'],
        message: 'Positions are required for a position mode',
      })
    }
    if (value.type !== 'address' && value.changes.labels?.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['changes', 'labels'], message: 'A label is required' })
    }
  })
  .transform((value) => ({
    ...value,
    ...(value.changes.positions
      ? {
          positionMode: value.changes.positions.length === 1 ? ('main' as const) : ('all' as const),
        }
      : {}),
  }))

export type ReportSubmission = z.infer<typeof reportSubmissionSchema>
export type ReportImportError = { row: number; code: string; message: string }
export type ReportImportFormat = 'csv' | 'json' | 'ndjson'
export interface ReportImportCommand {
  version: 1
  importId: string
  sourceId: string
  format: ReportImportFormat
  payload: string
  receivedAt: string
}
export interface ParsedReportBatch {
  version: 1
  importId: string
  sourceId: string
  receivedAt: string
  reports: ReportSubmission[]
  reportRows?: number[]
  errors: ReportImportError[]
  total: number
}
export interface ReportRecord {
  id: string
  importId: string
  sourceId: string
  type: ReportType
  targetId: string
  districtId: string
  operation: ReportOperation
  status: ReportStatus
  author: string | null
  externalRef: string | null
  reportedAt: string | null
  receivedAt: string
  updatedAt: string
  revision: number
  changes: Entity
  submittedChanges?: Entity
  base: Entity | null
  proposal: Entity | null
  positionMode: 'main' | 'all' | null
}
