import type { PostalInput, PostalResult } from './lookup.js'
import { PostalError, parsePostalInput } from './lookup.js'

export interface PostalEnrichment {
  status: 'matched' | 'not-found' | 'ambiguous'
  codes: string[]
  labels: Record<string, string>
}

export interface PostalMessage {
  id: string
  meta?: Record<string, unknown>
  rows: (Record<string, unknown> & { __balRowIndex: number })[]
  [key: string]: unknown
}

export class InvalidPostalMessage extends Error {
  constructor() {
    super('Invalid BAL postal enrichment message')
    this.name = 'InvalidPostalMessage'
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function parsePostalMessage(content: unknown): PostalMessage {
  let input = content
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      throw new InvalidPostalMessage()
    }
  }
  if (
    !record(input) ||
    typeof input.id !== 'string' ||
    !input.id.trim() ||
    input.id.length > 200 ||
    !Array.isArray(input.rows) ||
    input.rows.length === 0 ||
    (input.meta !== undefined && !record(input.meta))
  )
    throw new InvalidPostalMessage()
  const indexes = new Set<number>()
  for (const row of input.rows) {
    if (
      !record(row) ||
      typeof row.commune_insee !== 'string' ||
      !Number.isSafeInteger(row.__balRowIndex) ||
      Number(row.__balRowIndex) < 0 ||
      indexes.has(Number(row.__balRowIndex))
    )
      throw new InvalidPostalMessage()
    indexes.add(Number(row.__balRowIndex))
    postalInput(row)
  }
  return input as PostalMessage
}

function postalInput(row: Record<string, unknown>): PostalInput {
  const coordinate = (value: unknown) => (typeof value === 'string' ? value.trim() : value)
  const long = coordinate(row.long)
  const lat = coordinate(row.lat)
  const missing = (value: unknown) => value === undefined || value === ''
  try {
    return parsePostalInput(
      {
        inseeCom:
          typeof row.commune_insee === 'string' ? row.commune_insee.trim() : row.commune_insee,
        ...(missing(long) && missing(lat) ? {} : { long, lat }),
      },
      'bal',
    )
  } catch {
    throw new InvalidPostalMessage()
  }
}

/** The worker and HTTP consultation use the same lookup and reference repository. */
export const createPostalEnricher =
  (lookup: (input: PostalInput) => Promise<PostalResult>) =>
  async (content: unknown): Promise<PostalMessage> =>
    enrichPostalRows(parsePostalMessage(content), lookup)

export async function enrichPostalRows(
  message: PostalMessage,
  lookup: (input: PostalInput) => Promise<PostalResult>,
): Promise<PostalMessage> {
  const rows: PostalMessage['rows'] = []
  // Sequential reads bound database pressure for large BAL files.
  for (const row of message.rows) {
    let postal: PostalEnrichment
    try {
      const result = await lookup(postalInput(row))
      postal = {
        status: 'matched',
        codes: Array.isArray(result.code_postal) ? result.code_postal : [result.code_postal],
        labels: result.libelles_acheminement,
      }
    } catch (error) {
      if (!(error instanceof PostalError) || ![404, 409].includes(error.status)) throw error
      postal = {
        status: error.status === 404 ? 'not-found' : 'ambiguous',
        codes: [],
        labels: {},
      }
    }
    rows.push({ ...row, ban_enrich_postal: postal })
  }
  return { ...message, rows }
}
