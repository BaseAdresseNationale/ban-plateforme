import { createHash } from 'node:crypto'

import type { Pool } from 'pg'

import { normalizeRoadLabel } from './keys.js'

const cogPattern = /^(?:[0-9]{5}|2[AB][0-9]{3})$/
const codePattern = /^[a-z0-9]{1,32}$/i
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

type Issue =
  | 'incomplete-source'
  | 'invalid-road'
  | 'foreign-road-prefix'
  | 'ambiguous-label'
  | 'ambiguous-toponym'

interface RoadCode {
  spelling: string | null
  aliases: Set<string>
  toponyms: Set<string>
}

export interface CommuneImport {
  cog: string
  source: string
  codeCaseVariants: number
  codes: { code: string; aliases: string[]; toponyms: string[] }[]
  issues: Partial<Record<Issue, number>>
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid historical snapshot structure')
  }
  return value as Record<string, unknown>
}

export function prepareHistoricalImport(snapshot: unknown): CommuneImport[] {
  const { source, communes } = object(snapshot)
  if (typeof source !== 'string' || !/^[\w./:@-]{1,160}$/.test(source)) {
    throw new Error('Expected a stable historical snapshot reference')
  }
  if (!Array.isArray(communes) || communes.length === 0) {
    throw new Error('Expected at least one commune in the historical snapshot')
  }
  const scopes = new Set<string>()
  return communes.map((entry) => {
    const { cog, complete, pseudoCodes, published } = object(entry)
    if (
      typeof cog !== 'string' ||
      !cogPattern.test(cog) ||
      scopes.has(cog) ||
      typeof complete !== 'boolean' ||
      !Array.isArray(pseudoCodes) ||
      !Array.isArray(published)
    ) {
      throw new Error('Invalid or duplicate commune in the historical snapshot')
    }
    scopes.add(cog)

    const issues: CommuneImport['issues'] = {}
    const report = (issue: Issue) => {
      issues[issue] = (issues[issue] ?? 0) + 1
    }
    if (!complete) report('incomplete-source')

    const roads = new Map<string, RoadCode>()
    const byLabel = new Map<string, Map<string, Set<string>>>()
    const byToponym = new Map<string, Set<string>>()
    const add = (code: unknown, name: unknown, id?: unknown) => {
      if (
        typeof code !== 'string' ||
        !codePattern.test(code) ||
        typeof name !== 'string' ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Mêmes caractères admis que dans target-key.
        /[\u0000-\u001f\u007f]/u.test(name) ||
        (id !== undefined && (typeof id !== 'string' || !uuidPattern.test(id)))
      ) {
        report('invalid-road')
        return
      }
      const label = normalizeRoadLabel(name)
      if (!label || [...label].length > 512) {
        report('invalid-road')
        return
      }
      const key = code.toLowerCase()
      const road = roads.get(key) ?? {
        spelling: code,
        aliases: new Set<string>(),
        toponyms: new Set<string>(),
      }
      if (road.spelling !== code) road.spelling = null
      road.aliases.add(label)
      // Un UUID lié à un autre nom du même code ne suffit pas à identifier un homonyme.
      const matches = byLabel.get(label) ?? new Map<string, Set<string>>()
      const ids = matches.get(key) ?? new Set<string>()
      matches.set(key, ids)
      byLabel.set(label, matches)
      if (typeof id === 'string') {
        const toponym = id.toLowerCase()
        road.toponyms.add(toponym)
        ids.add(toponym)
        const codes = byToponym.get(toponym) ?? new Set<string>()
        codes.add(key)
        byToponym.set(toponym, codes)
      }
      roads.set(key, road)
    }

    for (const raw of pseudoCodes) {
      const { codeCommune, codeVoie, nomVoie } = object(raw)
      if (codeCommune !== undefined && codeCommune !== cog) report('foreign-road-prefix')
      else add(codeVoie, nomVoie)
    }
    for (const raw of published) {
      const { idVoie, nomVoie, toponymId } = object(raw)
      const match = typeof idVoie === 'string' ? /^([^_]+)_([^_]+)$/.exec(idVoie) : null
      if (!match) report('invalid-road')
      else if (match[1].toUpperCase() !== cog) report('foreign-road-prefix')
      else add(match[2], nomVoie, toponymId)
    }
    for (const matches of byLabel.values()) {
      if (matches.size < 2) continue
      for (const ids of matches.values()) {
        if ([...ids].some((id) => byToponym.get(id)?.size === 1)) continue
        report('ambiguous-label')
        break
      }
    }
    for (const matches of byToponym.values()) {
      if (matches.size > 1) report('ambiguous-toponym')
    }
    let codeCaseVariants = 0
    const codes = [...roads.keys()].sort().map((code) => {
      const road = roads.get(code)
      if (!road) throw new Error('Missing historical code')
      if (road.spelling === null) codeCaseVariants++
      return { code, aliases: [...road.aliases].sort(), toponyms: [...road.toponyms].sort() }
    })
    const digest = createHash('sha256').update(JSON.stringify(codes)).digest('hex')
    return { cog, source: `${source}@sha256:${digest}`, codes, codeCaseVariants, issues }
  })
}

export async function applyCommuneImport(
  pool: Pick<Pool, 'connect'>,
  plan: CommuneImport,
): Promise<'initialized' | 'already-initialized' | 'blocked' | 'registry-conflict'> {
  if (Object.keys(plan.issues).length > 0) return 'blocked'

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout = '5s'")
    await client.query('INSERT INTO target_key.commune(cog) VALUES($1) ON CONFLICT DO NOTHING', [
      plan.cog,
    ])
    const {
      rows: [commune],
    } = await client.query(
      'SELECT initialized,source FROM target_key.commune WHERE cog=$1 FOR UPDATE',
      [plan.cog],
    )
    if (commune.initialized) {
      await client.query('ROLLBACK')
      return commune.source === plan.source ? 'already-initialized' : 'registry-conflict'
    }
    const existing = await client.query('SELECT 1 FROM target_key.code WHERE cog=$1 LIMIT 1', [
      plan.cog,
    ])
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK')
      return 'registry-conflict'
    }
    for (const { code, aliases, toponyms } of plan.codes) {
      const {
        rows: [{ id }],
      } = await client.query(
        "INSERT INTO target_key.code(cog,code,origin) VALUES($1,$2,'preserved') RETURNING id",
        [plan.cog, code],
      )
      await client.query(
        'INSERT INTO target_key.alias(cog,label,code_id) SELECT $1,label,$2 FROM unnest($3::text[]) AS label',
        [plan.cog, id, aliases],
      )
      await client.query(
        'INSERT INTO target_key.binding(cog,toponym_id,code_id) SELECT $1,toponym,$2 FROM unnest($3::uuid[]) AS toponym',
        [plan.cog, id, toponyms],
      )
    }
    await client.query('UPDATE target_key.commune SET initialized=true,source=$2 WHERE cog=$1', [
      plan.cog,
      plan.source,
    ])
    await client.query('COMMIT')
    return 'initialized'
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
