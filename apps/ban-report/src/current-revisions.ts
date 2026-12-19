import { legacyCog } from './reads.js'

export interface CurrentRevision {
  id: string
  publishedAt: string | null
}
export class CurrentRevisionsUnavailable extends Error {
  constructor() {
    super('Current revisions unavailable')
  }
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function createCurrentRevisionReader(options: {
  baseUrl: string
  fetch?: typeof globalThis.fetch
  now?: () => number
  ttlMs?: number
  maximumBytes?: number
}) {
  let url: URL
  try {
    const base = new URL(options.baseUrl)
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    ) {
      throw new Error('Invalid URL')
    }
    base.pathname = `${base.pathname.replace(/\/$/, '')}/`
    url = new URL('current-revisions', base)
  } catch {
    throw new Error('Invalid current revision service configuration')
  }
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const ttl = options.ttlMs ?? 600_000
  const maximum = options.maximumBytes ?? 16 * 1024 * 1024
  if (!Number.isFinite(ttl) || ttl <= 0 || !Number.isSafeInteger(maximum) || maximum < 1) {
    throw new Error('Invalid current revision cache configuration')
  }
  let cached: { until: number; revisions: ReadonlyMap<string, CurrentRevision> } | undefined
  let pending: Promise<ReadonlyMap<string, CurrentRevision>> | undefined
  const load = async (): Promise<ReadonlyMap<string, CurrentRevision>> => {
    try {
      const response = await transport(url, {
        headers: { accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok || !response.body) throw new CurrentRevisionsUnavailable()
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          total += chunk.value.byteLength
          if (total > maximum) throw new CurrentRevisionsUnavailable()
          chunks.push(chunk.value)
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const rows = Array.isArray(payload)
        ? payload
        : record(payload)
          ? (payload.data ?? payload.revisions)
          : undefined
      if (!Array.isArray(rows)) throw new CurrentRevisionsUnavailable()
      const result = new Map<string, CurrentRevision>()
      for (const row of rows) {
        if (!record(row)) throw new CurrentRevisionsUnavailable()
        const cog =
          row.codeCommune === null || row.codeCommune === undefined
            ? ''
            : String(row.codeCommune).padStart(5, '0')
        if (!legacyCog(cog)) continue
        const id =
          typeof row.id === 'string'
            ? row.id
            : typeof row.id === 'number' && Number.isSafeInteger(row.id)
              ? String(row.id)
              : ''
        if (!id.trim()) throw new CurrentRevisionsUnavailable()
        const publishedAt = row.publishedAt ?? null
        if (
          publishedAt !== null &&
          (typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt)))
        ) {
          throw new CurrentRevisionsUnavailable()
        }
        const previous = result.get(cog)
        if (previous && (previous.id !== id || previous.publishedAt !== publishedAt)) {
          throw new CurrentRevisionsUnavailable()
        }
        result.set(cog, { id, publishedAt })
      }
      if (rows.length > 0 && result.size === 0) throw new CurrentRevisionsUnavailable()
      cached = { until: now() + ttl, revisions: result }
      return result
    } catch {
      throw new CurrentRevisionsUnavailable()
    }
  }
  return (): Promise<ReadonlyMap<string, CurrentRevision>> => {
    if (cached && cached.until > now()) return Promise.resolve(cached.revisions)
    if (!pending)
      pending = load().finally(() => {
        pending = undefined
      })
    return pending
  }
}
