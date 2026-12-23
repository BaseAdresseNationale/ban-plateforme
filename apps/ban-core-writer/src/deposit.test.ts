import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { type Deposit, fingerprint, parseWriterMessage, withDeposit } from './deposit.js'

const message = { id: 'fictive', rows: [{ commune_insee: '96001', voie_nom: 'Fictive' }] }

describe('durable writer receipt', () => {
  it('hashes the complete content independently of object property order', () => {
    expect(fingerprint(message)).toBe(fingerprint({ rows: message.rows, id: message.id }))
    expect(fingerprint(message)).not.toBe(fingerprint({ ...message, meta: { changed: true } }))
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]))
  })
  it('orders distinct Unicode keys independently of their insertion order', () => {
    const first = { é: 'first', 'e\u0301': 'second' }
    const reordered = { 'e\u0301': 'second', é: 'first' }
    expect(fingerprint({ rows: [first] })).toBe(fingerprint({ rows: [reordered] }))
    expect(fingerprint(first)).not.toBe(fingerprint({ é: 'second', 'e\u0301': 'first' }))
    expect(fingerprint(first)).not.toBe(fingerprint({ é: 'first' }))
  })
  it.each([null, 'invalid JSON', {}, { id: ' ', rows: [] }, { id: 'x', rows: [null] }])(
    'rejects malformed envelopes without requiring a connection',
    (input) => {
      expect(() => parseWriterMessage(input)).toThrow()
    },
  )
  it('binds only structured contributions to their projection across writer upgrades', async () => {
    const postal = {
      ...message,
      rows: [
        {
          ...message.rows[0],
          ban_enrich_postal: { status: 'not-found', codes: [], labels: {} },
        },
      ],
    }
    const csv = { ...message, rows: [{ ...message.rows[0], ban_enrich_postal: 'source' }] }
    let stored: { fingerprint: string; postgres_done: boolean; completed: boolean } | undefined
    const query = vi.fn(async (sql: string, values: string[] = []) => {
      if (sql.startsWith('INSERT')) {
        stored = { fingerprint: values[1], postgres_done: false, completed: false }
      }
      return { rows: stored ? [stored] : [] }
    })
    const pool = { connect: async () => ({ query, release: vi.fn() }) } as unknown as Pool
    const read = ({ deposit }: { deposit: Deposit }) => Promise.resolve(deposit.fingerprint)
    for (const input of [message, csv]) {
      stored = undefined
      expect(await withDeposit(pool, input, read)).toBe(fingerprint(input))
    }

    stored = undefined
    const digest = await withDeposit(pool, postal, read)
    // Un ancien writer compare toujours le reçu avec la seule empreinte du message.
    expect(digest).not.toBe(fingerprint(postal))
    stored = { fingerprint: digest, postgres_done: true, completed: false }
    expect(await withDeposit(pool, postal, read)).toBe(digest)
    const process = vi.fn()
    stored.fingerprint = fingerprint(postal)
    await expect(withDeposit(pool, postal, process)).rejects.toThrow('projection')
    expect(process).not.toHaveBeenCalled()
    expect(stored.fingerprint).toBe(fingerprint(postal))
    stored.completed = true
    expect(await withDeposit(pool, postal, read)).toBe(fingerprint(postal))
  })

  it('resumes the same receipt and rejects reuse before any mutation', async () => {
    let receipt: Deposit | undefined
    let rank = 0
    const query = vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.startsWith('SELECT *')) return { rows: receipt ? [receipt] : [] }
      if (sql.startsWith('INSERT')) {
        receipt = {
          id: String(values[0]),
          fingerprint: String(values[1]),
          rank: String(++rank),
          postgres_done: false,
          with_ids: null,
          completed: false,
          retry_count: 0,
          disposition: 'ready',
          due_at: null,
        }
        return { rows: [receipt] }
      }
      return { rows: [] }
    })
    const release = vi.fn()
    const pool = { connect: async () => ({ query, release }) } as unknown as Pool
    const first = await withDeposit(pool, message, async (p) => p.deposit)
    first.postgres_done = true
    first.retry_count = 2
    const resumed = await withDeposit(pool, message, async (p) => p.deposit)
    expect(resumed).toEqual({ ...first, rank: '1', retry_count: 2, postgres_done: true })
    const run = vi.fn()
    await expect(withDeposit(pool, { ...message, rows: [] }, run)).rejects.toThrow(
      'contenu différent',
    )
    expect(run).not.toHaveBeenCalled()
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'))).toHaveLength(1)
    expect(query).toHaveBeenCalledWith('ROLLBACK')
    expect(release).toHaveBeenCalledTimes(3)
  })
})
