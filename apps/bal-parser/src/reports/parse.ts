import Papa from 'papaparse'

import type {
  ParsedReportBatch,
  ReportImportCommand,
  ReportImportError,
  ReportSubmission,
  ReportType,
} from '@ban/shared-lib'
import { reportLimits, reportSubmissionSchema, reportUuid } from '@ban/shared-lib'

type Row = Record<string, string>
type CsvRow = { index: number; values: Row; malformed: boolean }
type Group = { rows: CsvRow[]; metadata: Record<string, unknown> }
type Changes = ReportSubmission['changes']
type ParseResult = Pick<ParsedReportBatch, 'reports' | 'reportRows' | 'errors' | 'total'>

const positions: Record<string, string> = {
  entrée: 'entrance',
  bâtiment: 'building',
  'cage d’escalier': 'staircase identifier',
  logement: 'unit identifier',
  'service technique': 'utility service',
  'délivrance postale': 'postal delivery',
  parcelle: 'parcel',
  segment: 'segment',
  autre: 'other',
}
const sourceColumns = ['ban_report_source', 'ban_report_source_id', 'ban_report_source_secondary']
const optionalMetadata = [
  ['ban_report_external_ref', 'externalRef'],
  ['ban_report_author', 'author'],
  ['ban_report_date', 'reportedAt'],
] as const

export class ReportParseError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ReportParseError'
  }
}

const failure = (code: string, message: string): never => {
  throw new ReportParseError(code, message)
}
const read = (row: Row, column: string): string | undefined => {
  const value = row[column]
  if (value === undefined || value === '#') return undefined
  return value === '\\#' ? '#' : value
}
const uuid = (value: string | undefined): string => {
  const result = reportUuid.safeParse(value)
  return result.success ? result.data : failure('invalid_identifier', 'Identifiant UUIDv4 invalide')
}
const number = (value: string | undefined): number => {
  if (value === undefined || value === '' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
    return failure('invalid_number', 'Valeur numérique invalide')
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : failure('invalid_number', 'Valeur numérique invalide')
}
const boolean = (value: string): boolean => {
  if (['1', 'true'].includes(value)) return true
  if (['0', 'false'].includes(value)) return false
  return failure('invalid_boolean', 'Valeur booléenne attendue : 0 ou 1')
}

const metadata = (row: Row): Record<string, unknown> => {
  const districtId = uuid(row.id_ban_commune)
  if (row.id_ban_adresse === '#' || (!row.id_ban_adresse && row.id_ban_toponyme === '#')) {
    return failure('invalid_identifier', 'Les identifiants de ciblage ne peuvent être masqués')
  }
  const type: ReportType = row.id_ban_adresse
    ? 'address'
    : row.id_ban_toponyme
      ? 'toponym'
      : 'district'
  const targetId = uuid(
    type === 'address'
      ? row.id_ban_adresse
      : type === 'toponym'
        ? row.id_ban_toponyme
        : row.id_ban_commune,
  )
  const operation = row.ban_report_operation
  if (!['create', 'update', 'disable'].includes(operation)) {
    return failure('invalid_operation', 'Opération attendue : create, update ou disable')
  }
  const result: Record<string, unknown> = { type, targetId, districtId, operation }
  for (const [column, field] of optionalMetadata) {
    const value = row[column]
    if (value === '#') {
      return failure('invalid_metadata', 'Les métadonnées ne peuvent être masquées')
    }
    if (value !== undefined && value !== '') result[field] = value
  }
  return result
}

const labelChanges = (row: Row, base: string): Record<string, string | null> => {
  const changes: Record<string, string | null> = {}
  for (const key of Object.keys(row)) {
    if (key !== base && !key.startsWith(`${base}_`)) continue
    const code = key === base ? 'fra' : key.slice(base.length + 1).toLowerCase()
    if (key !== base && code === 'fra') continue
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code)) continue
    const value = read(row, key)
    if (value !== undefined) changes[code] = value === '' ? null : value
  }
  return changes
}

const geometry = (row: Row, type: ReportType): Record<string, unknown> | null | undefined => {
  const longitude = read(row, 'long')
  const latitude = read(row, 'lat')
  const projectedX = read(row, 'x')
  const projectedY = read(row, 'y')
  if (longitude === undefined && latitude === undefined) {
    if (projectedX !== undefined || projectedY !== undefined) {
      return failure('incomplete_position', 'La localisation nécessite longitude et latitude')
    }
    if (
      type === 'address' &&
      (read(row, 'position') !== undefined ||
        (read(row, 'ban_position_principale') !== undefined &&
          read(row, 'ban_position_principale') !== ''))
    ) {
      return failure('incomplete_position', 'Le type de position nécessite des coordonnées')
    }
    return undefined
  }
  if (longitude === undefined || latitude === undefined) {
    return failure('incomplete_position', 'Longitude et latitude doivent être fournies ensemble')
  }
  if (type === 'toponym' && longitude === '' && latitude === '') return null
  const coordinates = [number(longitude), number(latitude)]
  if (projectedX !== undefined || projectedY !== undefined) {
    if (projectedX === undefined || projectedY === undefined) {
      return failure('incomplete_position', 'Coordonnées projetées incomplètes')
    }
    number(projectedX)
    number(projectedY)
  }
  return { type: 'Point', coordinates }
}

const changesForRow = (row: Row, type: ReportType): Changes => {
  const changes: Record<string, unknown> = {}
  const updatedAt = read(row, 'date_der_maj')
  if (updatedAt !== undefined) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(updatedAt) ? `${updatedAt}T00:00:00.000Z` : updatedAt
    const isoPattern = new RegExp(
      '^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d' +
        '(?:\\.\\d+)?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$',
    )
    const day = iso.slice(0, 10)
    if (!isoPattern.test(iso) || Number.isNaN(Date.parse(iso))) {
      return failure('invalid_date', 'Date métier invalide')
    }
    const normalized = new Date(iso).toISOString()
    if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
      return failure('invalid_date', 'Date métier invalide')
    }
    changes.updatedAt = normalized
  }
  const labelBase =
    type === 'district'
      ? 'commune_nom'
      : type === 'address'
        ? 'lieudit_complement_nom'
        : Object.hasOwn(row, 'toponyme')
          ? 'toponyme'
          : 'voie_nom'
  const labels = labelChanges(row, labelBase)
  if (Object.keys(labels).length) changes.labelChanges = labels

  const historicalDistrict = read(row, 'id_ban_commune_historique')
  if (historicalDistrict !== undefined) changes.historicalDistrictID = historicalDistrict || null
  const historicalCode = read(row, 'commune_deleguee_insee')
  if (historicalCode !== undefined) changes.historicalInseeCode = historicalCode || null

  if (type === 'district') {
    const code = read(row, 'commune_insee')
    if (code !== undefined) changes.inseeCode = code
  } else {
    changes.districtID = uuid(row.id_ban_commune)
  }
  if (type === 'address') {
    const mainToponym = read(row, 'id_ban_toponyme')
    if (mainToponym !== undefined) changes.mainToponymID = uuid(mainToponym)
    const numeric = read(row, 'numero')
    if (numeric !== undefined) {
      changes.number = number(numeric)
      if (changes.number === 99999) {
        return failure('invalid_number', 'Le numéro 99999 est réservé aux toponymes sans adresse')
      }
    }
    const suffix = read(row, 'suffixe')
    if (suffix !== undefined) changes.suffix = suffix || null
    const certified = read(row, 'certification_commune')
    if (certified !== undefined) changes.certified = boolean(certified)
    const secondary = read(row, 'id_ban_toponymes_secondaires')
    if (secondary !== undefined) {
      changes.secondaryToponymIDs = secondary ? secondary.split('|') : []
    }
    const postal = read(row, 'ban_code_postal')
    if (postal !== undefined) changes.postalCodes = postal ? [postal] : []
  }
  if (type !== 'district') {
    const point = geometry(row, type)
    if (type === 'toponym' && point !== undefined) changes.geometry = point
    if (type === 'address' && point) {
      const position = read(row, 'position')
      if (!position || (!positions[position] && !Object.values(positions).includes(position))) {
        return failure('invalid_position', 'Type de position non reconnu')
      }
      changes.positions = [{ type: positions[position] ?? position, geometry: point }]
    }
  }
  return changes as Changes
}

const errorFor = (row: number, error: unknown): ReportImportError => ({
  row,
  code: error instanceof ReportParseError ? error.code : 'invalid_report',
  message:
    error instanceof ReportParseError ? error.message : 'Signalement non conforme au contrat',
})

const parseCsv = (payload: string): ParseResult => {
  const parsed = Papa.parse<string[]>(payload.replace(/^\uFEFF/, ''), {
    delimiter: ';',
    skipEmptyLines: 'greedy',
    header: false,
  })
  const [header, ...data] = parsed.data
  if (!header || !data.length) {
    return failure('empty_import', 'Le fichier ne contient aucun signalement')
  }
  if (data.length > reportLimits.rows) {
    return failure('row_limit', 'Trop de lignes dans le fichier')
  }
  if (new Set(header).size !== header.length || header.some((value) => value === '')) {
    return failure('invalid_header', 'En-tête vide ou colonne dupliquée')
  }
  if (sourceColumns.some((column) => header.includes(column))) {
    return failure('untrusted_source', 'La source principale est déterminée par le token')
  }
  if (parsed.errors.some((error) => error.type === 'Quotes')) {
    return failure('invalid_csv', 'Structure CSV invalide')
  }
  const errors: ReportImportError[] = []
  const groups = new Map<string, Group>()
  const badGroups = new Map<string, ReportImportError>()
  for (const [offset, cells] of data.entries()) {
    const index = offset + 2
    const values: Row = Object.fromEntries(header.map((key, column) => [key, cells[column] ?? '']))
    try {
      const rowMetadata = metadata(values)
      const key = rowMetadata.externalRef
        ? `external:${rowMetadata.externalRef}`
        : JSON.stringify([rowMetadata.type, rowMetadata.targetId, rowMetadata.operation])
      const group = groups.get(key) ?? { rows: [], metadata: rowMetadata }
      group.rows.push({ index, values, malformed: cells.length !== header.length })
      groups.set(key, group)
      if (JSON.stringify(group.metadata) !== JSON.stringify(rowMetadata)) {
        badGroups.set(
          key,
          errorFor(
            index,
            new ReportParseError(
              'inconsistent_metadata',
              'Métadonnées incompatibles pour un signalement',
            ),
          ),
        )
      }
    } catch (error) {
      errors.push(errorFor(index, error))
      const reference = values.ban_report_external_ref
      if (reference) badGroups.set(`external:${reference}`, errorFor(index, error))
    }
  }
  if (groups.size > reportLimits.batch) {
    return failure('report_limit', 'Trop de signalements dans un import')
  }
  const reports: ReportSubmission[] = []
  const reportRows: number[] = []
  for (const [key, group] of groups) {
    try {
      const invalid = badGroups.get(key)
      if (invalid) throw new ReportParseError(invalid.code, invalid.message)
      const type = group.metadata.type as ReportType
      let changes: Changes = {}
      const gathered: NonNullable<Changes['positions']> = []
      const principalIndices: number[] = []
      for (const row of group.rows) {
        if (row.malformed) {
          return failure('invalid_csv', 'Nombre de cellules différent de l’en-tête')
        }
        if (group.metadata.operation === 'disable') continue
        const rowChanges = changesForRow(row.values, type)
        if (rowChanges.positions) {
          const principal = read(row.values, 'ban_position_principale')
          if (principal !== undefined && principal !== '' && boolean(principal)) {
            principalIndices.push(gathered.length)
          }
          gathered.push(...rowChanges.positions)
        }
        changes = {
          ...changes,
          ...rowChanges,
          ...(changes.labelChanges || rowChanges.labelChanges
            ? {
                labelChanges: { ...changes.labelChanges, ...rowChanges.labelChanges },
              }
            : {}),
        }
      }
      if (principalIndices.length > 1) {
        return failure('multiple_main_positions', 'Plusieurs positions sont déclarées principales')
      }
      if (gathered.length) {
        const selected = principalIndices[0]
        if (selected !== undefined && selected !== 0) {
          gathered.unshift(...gathered.splice(selected, 1))
        }
        changes.positions = gathered
      }
      const result = reportSubmissionSchema.safeParse({
        ...group.metadata,
        changes,
        ...(gathered.length ? { positionMode: gathered.length === 1 ? 'main' : 'all' } : {}),
      })
      if (!result.success) return failure('invalid_report', 'Signalement non conforme au contrat')
      reports.push(result.data)
      reportRows.push(group.rows[0].index)
    } catch (error) {
      for (const row of group.rows) errors.push(errorFor(row.index, error))
    }
  }
  return { reports, reportRows, errors: errors.sort((a, b) => a.row - b.row), total: data.length }
}

const parseJson = (payload: string, ndjson: boolean): ParseResult => {
  let entries: { value: unknown; row: number }[]
  if (!ndjson) {
    let value: unknown
    try {
      value = JSON.parse(payload)
    } catch {
      return failure('invalid_json', 'JSON invalide')
    }
    const values = Array.isArray(value) ? value : [value]
    entries = values.map((entry, index) => ({ value: entry, row: index + 1 }))
  } else {
    const lines = payload.replace(/^\uFEFF/, '').split(/\r?\n/)
    entries = lines.flatMap((line, index) => {
      if (!line.trim()) return []
      try {
        return [{ value: JSON.parse(line) as unknown, row: index + 1 }]
      } catch {
        return [{ value: undefined, row: index + 1 }]
      }
    })
  }
  if (!entries.length) return failure('empty_import', 'Le fichier ne contient aucun signalement')
  const first = entries[0].value as { meta?: Record<string, unknown> } | undefined
  const exported = ndjson && first?.meta?.note === 'stream-start'
  if (exported) {
    const last = entries.at(-1)?.value as { meta?: Record<string, unknown> } | undefined
    if (
      first.meta?.format !== 'ban-change-reports' ||
      first.meta.formatVersion !== '1.0' ||
      last?.meta?.note !== 'stream-end'
    ) {
      return failure('invalid_stream', 'Enveloppe de signalements invalide ou incomplète')
    }
    const stats = last.meta.stats as { count?: unknown } | undefined
    if (!stats || stats.count !== entries.length - 2) {
      return failure('invalid_stream', 'Le compteur du fichier ne correspond pas à son contenu')
    }
    entries = entries.slice(1, -1).map((entry) => ({
      ...entry,
      value: (entry.value as { submission?: unknown } | undefined)?.submission,
    }))
  }
  if (entries.length > reportLimits.batch) {
    return failure('report_limit', 'Trop de signalements dans un import')
  }
  const reports: ReportSubmission[] = []
  const reportRows: number[] = []
  const errors: ReportImportError[] = []
  for (const entry of entries) {
    const result = reportSubmissionSchema.safeParse(entry.value)
    if (!result.success) {
      errors.push(
        errorFor(
          entry.row,
          new ReportParseError('invalid_report', 'Signalement non conforme au contrat'),
        ),
      )
      continue
    }
    const report = result.data
    if (report.changes.positions && !report.positionMode) {
      report.positionMode = report.changes.positions.length === 1 ? 'main' : 'all'
    }
    reports.push(report)
    reportRows.push(entry.row)
  }
  return { reports, reportRows, errors, total: entries.length }
}

export const assertReportImportCommand = (input: unknown): ReportImportCommand => {
  if (!input || typeof input !== 'object') {
    return failure('invalid_command', 'Commande d’import invalide')
  }
  const command = input as Partial<ReportImportCommand>
  if (
    command.version !== 1 ||
    !reportUuid.safeParse(command.importId).success ||
    typeof command.sourceId !== 'string' ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(command.sourceId) ||
    !['csv', 'json', 'ndjson'].includes(command.format ?? '') ||
    typeof command.payload !== 'string' ||
    typeof command.receivedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(command.receivedAt) ||
    Number.isNaN(Date.parse(command.receivedAt))
  ) {
    return failure('invalid_command', 'Commande d’import invalide')
  }
  return command as ReportImportCommand
}

export const parseReportImport = (input: unknown): ParsedReportBatch => {
  const command = assertReportImportCommand(input)
  const batch = {
    version: 1 as const,
    importId: command.importId,
    sourceId: command.sourceId,
    receivedAt: command.receivedAt,
  }
  try {
    if (Buffer.byteLength(command.payload, 'utf8') > reportLimits.bytes) {
      return failure('size_limit', 'Import supérieur à la taille autorisée')
    }
    const parsed =
      command.format === 'csv'
        ? parseCsv(command.payload)
        : parseJson(command.payload, command.format === 'ndjson')
    return { ...batch, ...parsed }
  } catch (error) {
    return { ...batch, reports: [], reportRows: [], errors: [errorFor(0, error)], total: 0 }
  }
}
