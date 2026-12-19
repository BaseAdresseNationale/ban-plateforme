import type { AdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

import { cogSchema, districtIdSchema } from './context.js'
import type { DistrictRepository } from './repository.js'

export class AdministrativeInputError extends Error {}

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
    typeof row.commune_insee === 'string' ? row.commune_insee.trim() : row.commune_insee,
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
      districtIdOf(row)
      cogOf(row)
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
    // Un CSV peut contenir cette colonne annexe. Seul le résultat de notre lecture fait foi.
    const { ban_enrich_administrative_context: _, ...source } = row
    const id = districtIdOf(row)
    if (!id) {
      rows.push(source)
      continue
    }
    const cog = cogOf(row)
    const cached = contexts.get(id)
    if (cached && cached.cog !== cog) {
      throw new AdministrativeInputError('Inconsistent district COG')
    }
    let context = cached?.context
    if (!cached) {
      const state = await repository.read(id)
      if (
        state?.active &&
        state.cog === cog &&
        state.stored?.sourceCog === cog &&
        state.stored.revision
      ) {
        context = parseAdministrativeContextUpdate({ districtId: id, ...state.stored })
      }
      contexts.set(id, { cog, context })
    }
    rows.push(context ? { ...source, ban_enrich_administrative_context: context } : source)
  }
  return { ...input, rows }
}
