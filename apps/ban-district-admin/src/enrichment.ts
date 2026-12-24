import type { AdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

import { cogSchema, districtIdSchema } from './context.js'
import type { DistrictRepository } from './repository.js'

export class AdministrativeInputError extends Error {}
export class AdministrativeContextUnavailable extends Error {
  constructor(readonly detail: 'district-missing' | 'district-inactive' | 'district-cog-missing') {
    super(detail)
  }
}

export interface AdministrativeBalMessage {
  id: string
  meta?: Record<string, unknown>
  rows: Record<string, unknown>[]
  [key: string]: unknown
}

function districtIdOf(row: Record<string, unknown>) {
  const id = row.id_ban_commune
  if (id === undefined || id === '') return undefined
  return districtIdSchema.parse(id).toLowerCase()
}

function cogOf(row: Record<string, unknown>) {
  return cogSchema.parse(
    typeof row.commune_insee === 'string'
      ? row.commune_insee.trim().toUpperCase()
      : row.commune_insee,
  )
}

export function parseAdministrativeBal(value: unknown): AdministrativeBalMessage {
  try {
    const input = typeof value === 'string' ? JSON.parse(value) : value
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      typeof input.id !== 'string' ||
      !input.id.trim() ||
      !Array.isArray(input.rows) ||
      input.rows.length === 0
    ) {
      throw new Error()
    }
    const indexes = new Set<number>()
    for (const row of input.rows) {
      if (
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        !Number.isSafeInteger(row.__balRowIndex) ||
        row.__balRowIndex < 0 ||
        indexes.has(row.__balRowIndex)
      )
        throw new Error()
      indexes.add(row.__balRowIndex)
      if (!districtIdOf(row)) cogOf(row)
    }
    return input
  } catch {
    throw new AdministrativeInputError('Invalid administrative enrichment input')
  }
}

export async function enrichAdministrativeContext(
  content: unknown,
  repository: Pick<DistrictRepository, 'read'>,
): Promise<AdministrativeBalMessage> {
  const input = parseAdministrativeBal(content)
  const contexts = new Map<string, { cog: string; context?: AdministrativeContextUpdate }>()
  const rows: AdministrativeBalMessage['rows'] = []
  for (const row of input.rows) {
    // Une colonne annexe du CSV ne fait jamais foi pour le contexte administratif.
    const {
      ban_enrich_administrative_context: _context,
      ban_enrich_main_cog: _mainCog,
      ban_enrich_is_main_cog: _isMain,
      ...source
    } = row
    const id = districtIdOf(row)
    if (!id) {
      rows.push({ ...source, commune_insee: cogOf(row) })
      continue
    }
    let entry = contexts.get(id)
    if (!entry) {
      const state = await repository.read(id)
      if (!state) throw new AdministrativeContextUnavailable('district-missing')
      if (!state.active) throw new AdministrativeContextUnavailable('district-inactive')
      const cog = state.cog
      if (!cog) throw new AdministrativeContextUnavailable('district-cog-missing')
      entry = { cog }
      if (state.stored?.sourceCog === cog && state.stored.revision) {
        entry.context = parseAdministrativeContextUpdate({ districtId: id, ...state.stored })
      }
      contexts.set(id, entry)
    }
    // Avec un Ban-ID, le code utilisé par tous les services vient du référentiel.
    rows.push({
      ...source,
      commune_insee: entry.cog,
      ...(entry.context && { ban_enrich_administrative_context: entry.context }),
    })
  }
  return { ...input, rows }
}
