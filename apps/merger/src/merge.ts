export const requiredEnrichers = [
  'beautifier',
  'target-key',
  'old-district',
  'postal-code',
] as const
export type Enricher = (typeof requiredEnrichers)[number]

type Row = Record<string, unknown> & { __balRowIndex: number }
export interface EnrichedBal {
  id: string
  rows: Row[]
  meta?: Record<string, unknown>
  [key: string]: unknown
}
interface Pending {
  received: Set<string>
  rows: Map<number, Row>
  rowIndexes: number[]
  message: EnrichedBal
}

export class InvalidEnrichment extends Error {
  constructor() {
    super('Invalid BAL enrichment message')
  }
}

const record = (input: unknown): input is Record<string, unknown> =>
  input !== null && typeof input === 'object' && !Array.isArray(input)

function parse(content: unknown, enricher: string): EnrichedBal {
  let input = content
  if (typeof content === 'string') {
    try {
      input = JSON.parse(content)
    } catch {
      throw new InvalidEnrichment()
    }
  }
  if (
    !record(input) ||
    typeof input.id !== 'string' ||
    !input.id.trim() ||
    !Array.isArray(input.rows) ||
    input.rows.length === 0 ||
    !requiredEnrichers.includes(enricher as Enricher) ||
    (input.meta !== undefined && !record(input.meta))
  )
    throw new InvalidEnrichment()
  const indexes = new Set<number>()
  for (const row of input.rows) {
    if (
      !record(row) ||
      !Number.isSafeInteger(row.__balRowIndex) ||
      Number(row.__balRowIndex) < 0 ||
      indexes.has(Number(row.__balRowIndex))
    )
      throw new InvalidEnrichment()
    indexes.add(Number(row.__balRowIndex))
    if (enricher === 'postal-code') {
      const postal = row.ban_enrich_postal
      if (
        !record(postal) ||
        !['matched', 'not-found', 'ambiguous'].includes(String(postal.status)) ||
        !Array.isArray(postal.codes) ||
        !record(postal.labels)
      )
        throw new InvalidEnrichment()
    }
  }
  return input as EnrichedBal
}

/** In-memory join only: a missing enricher never turns into a partial success. */
export const createEnrichmentMerger = (publish: (message: EnrichedBal) => Promise<void>) => {
  const pending = new Map<string, Pending>()
  let tail = Promise.resolve()
  const merge = async (content: unknown, enricher: string) => {
    const input = parse(content, enricher)
    const incomingIndexes = input.rows.map((row) => row.__balRowIndex).sort((a, b) => a - b)
    const entry = pending.get(input.id) ?? {
      received: new Set<string>(),
      rows: new Map<number, Row>(),
      rowIndexes: incomingIndexes,
      message: input,
    }
    if (
      incomingIndexes.length !== entry.rowIndexes.length ||
      incomingIndexes.some((id, i) => id !== entry.rowIndexes[i])
    )
      throw new InvalidEnrichment()
    for (const row of input.rows)
      entry.rows.set(row.__balRowIndex, { ...entry.rows.get(row.__balRowIndex), ...row })
    entry.message = { ...entry.message, ...input, meta: { ...entry.message.meta, ...input.meta } }
    entry.received.add(enricher)
    pending.set(input.id, entry)
    if (!requiredEnrichers.every((service) => entry.received.has(service))) return false
    const output = {
      ...entry.message,
      rows: entry.rowIndexes.map((id) => {
        const row = entry.rows.get(id)
        if (!row) throw new InvalidEnrichment()
        return row
      }),
    }
    await publish(output)
    pending.delete(input.id)
    return true
  }
  return {
    accept(content: unknown, enricher: string) {
      // Avoid duplicate concurrent publication while a broker confirmation is pending.
      const task = tail.then(() => merge(content, enricher))
      tail = task.then(
        () => undefined,
        () => undefined,
      )
      return task
    },
    pendingCount: () => pending.size,
  }
}
