import type { AdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

import { cogSchema, districtIdSchema } from './context.js'
import type { DistrictRepository } from './repository.js'

export class AdministrativeInputError extends Error {}
export class AdministrativeContextUnavailable extends Error {}

export interface AdministrativeBalMessage {
  id: string
  meta?: Record<string, unknown>
  rows: Record<string, unknown>[]
  [key: string]: unknown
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
      districtIdSchema.parse(row.id_ban_commune)
      cogSchema.parse(row.commune_insee)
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
  const contexts = new Map<string, AdministrativeContextUpdate>()
  for (const row of input.rows) {
    const id = (row.id_ban_commune as string).toLowerCase()
    const cached = contexts.get(id)
    if (cached) {
      if (cached.sourceCog !== row.commune_insee) {
        throw new AdministrativeInputError('Inconsistent district COG')
      }
      continue
    }
    const state = await repository.read(id)
    if (
      !state?.active ||
      state.cog !== row.commune_insee ||
      !state.stored ||
      state.stored.sourceCog !== state.cog ||
      !state.stored.revision
    ) {
      throw new AdministrativeContextUnavailable('Administrative context missing or stale')
    }
    contexts.set(id, parseAdministrativeContextUpdate({ districtId: id, ...state.stored }))
  }
  return {
    ...input,
    rows: input.rows.map((row) => ({
      ...row,
      ban_enrich_administrative_context: contexts.get((row.id_ban_commune as string).toLowerCase()),
    })),
  }
}
