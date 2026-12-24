import type { Pool } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { BalRow } from '@ban/rabbitmq'

import { InvalidBalError } from './errors.js'
import { BalLifecycleRegressionError, persistBal } from './persistBal.js'

const row = {
  id_ban_commune: '00000000-0000-4000-8000-000000000001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
  id_ban_adresse: '00000000-0000-4000-8000-000000000003',
  commune_insee: '96001',
  voie_nom: 'Voie fictive',
  numero: '12',
}
const query = vi.fn()
const release = vi.fn()
const publish = vi.fn()
const pool = { connect: async () => ({ query, release }) } as unknown as Pool
const run = (rows: BalRow[] = [row]) => persistBal(pool, { id: 'synthetic-bal', rows }, publish)

describe('BAL persistence policy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    publish.mockReset().mockResolvedValue(undefined)
    query.mockReset().mockImplementation(async (sql: string, values: unknown[] = []) => ({
      rows: sql.startsWith('SELECT id') ? (values[0] as string[]).map((id) => ({ id })) : [],
      rowCount: 1,
    }))
  })
  it.each(['', '0', 0, '12', '99998', '99999'])(
    'persists complete IDs and distinguishes number %s',
    async (numero) => {
      await run([{ ...row, numero }])
      const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO ban.address'))
      if (numero === '99999') expect(insert).toBeUndefined()
      else expect(insert?.[1][4]).toBe(numero === '' ? null : Number(numero))
      const [objects, withIds] = publish.mock.calls[0]
      expect(withIds).toBe(true)
      expect(Object.keys(objects.districts)).toEqual([row.id_ban_commune])
      expect(Object.keys(objects.commonToponyms)).toEqual([row.id_ban_toponyme])
      expect(Object.keys(objects.addresses)).toHaveLength(numero === '99999' ? 0 : 1)
      expect(query.mock.calls.findIndex(([sql]) => sql === 'COMMIT')).toBeLessThan(
        query.mock.calls.findIndex(([sql]) => sql.includes('pg_advisory_unlock')),
      )
      expect(publish.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0])
    },
  )
  it.each(['', '0', '12', '99999'])(
    'accepts a first BAL without any IDs, number %s',
    async (numero) => {
      await run([{ ...row, id_ban_commune: '', id_ban_toponyme: '', id_ban_adresse: '', numero }])
      expect(query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
      const [objects, withIds] = publish.mock.calls[0]
      expect(withIds).toBe(false)
      expect(Object.keys(objects.districts)).toEqual(['no-id-district--96001'])
      expect(Object.keys(objects.addresses)).toHaveLength(['', '99999'].includes(numero) ? 0 : 1)
    },
  )
  it.each(['', '0', '12', '99999'])(
    'handles C/T without an address ID, number %s',
    async (numero) => {
      await run([{ ...row, id_ban_adresse: '', numero }])
      const [objects, withIds] = publish.mock.calls[0]
      expect(withIds).toBe(['', '99999'].includes(numero))
      expect(Object.keys(objects.addresses)).toHaveLength(['', '99999'].includes(numero) ? 0 : 1)
    },
  )
  it.each(['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse'] as const)(
    'uses one fallback for the whole mixed file when %s is missing',
    async (field) => {
      await run([row, { ...row, [field]: '' }])
      expect(query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
      expect(publish.mock.calls[0][1]).toBe(false)
      expect(Object.keys(publish.mock.calls[0][0].districts)).toEqual(['no-id-district--96001'])
    },
  )
  it('keeps stable IDs for mixed data and ignores a sentinel address ID', async () => {
    await run([
      row,
      { ...row, id_ban_toponyme: '00000000-0000-4000-8000-000000000004', numero: '99999' },
    ])
    const [objects, withIds] = publish.mock.calls[0]
    expect(withIds).toBe(true)
    expect(Object.keys(objects.commonToponyms)).toHaveLength(2)
    expect(Object.keys(objects.addresses)).toEqual([row.id_ban_adresse])
  })
  it('rejects regression before any write, including a complete commune sharing the file', async () => {
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('WITH districts') ? [{ '?column?': 1 }] : [],
      rowCount: 1,
    }))
    await expect(
      run([row, { ...row, commune_insee: '96002', id_ban_adresse: '' }]),
    ).rejects.toBeInstanceOf(BalLifecycleRegressionError)
    expect(query.mock.calls.find(([sql]) => sql.includes('WITH districts'))?.[1]).toEqual([
      ['96001', '96002'],
      [row.id_ban_commune],
      expect.any(String),
    ])
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false)
    expect(publish).not.toHaveBeenCalled()
    expect(query).toHaveBeenCalledWith('ROLLBACK')
    expect(release).toHaveBeenCalledOnce()
  })
  it('propagates a history lookup failure without publishing a fallback', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH districts')) throw new Error('History unavailable')
      return { rows: [], rowCount: 1 }
    })
    await expect(run([{ ...row, id_ban_adresse: '' }])).rejects.toThrow('History unavailable')
    expect(publish).not.toHaveBeenCalled()
  })
  it('rejects a stale district before any write or publication', async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 })
    await expect(run()).rejects.toThrow('code INSEE modifié')
    expect(query).toHaveBeenCalledWith('ROLLBACK')
    expect(query.mock.calls.some(([sql]) => /^(UPDATE|INSERT)/.test(sql))).toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })
  it('rolls back a partial PostgreSQL failure before publishing', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO ban.common_toponym')) throw new Error('Toponym write failed')
      return { rows: [{ id: row.id_ban_commune }], rowCount: 1 }
    })
    await expect(run()).rejects.toThrow('Toponym write failed')
    expect(query).toHaveBeenCalledWith('ROLLBACK')
    expect(publish).not.toHaveBeenCalled()
  })
  it('keeps a committed registration after a MongoDB failure and releases locks', async () => {
    publish.mockRejectedValueOnce(new Error('Mongo unavailable'))
    await expect(run()).rejects.toThrow('Mongo unavailable')
    expect(query).toHaveBeenCalledWith('COMMIT')
    expect(query).not.toHaveBeenCalledWith('ROLLBACK')
    expect(query.mock.calls.at(-1)?.[0]).toContain('pg_advisory_unlock')
    expect(release).toHaveBeenCalledOnce()
  })
  it('rejects invalid labels before attempting persistence', async () => {
    await expect(
      persistBal(pool, { id: 'synthetic-bal', rows: [{ ...row, voie_nom_bre: {} }] }, publish),
    ).rejects.toBeInstanceOf(TypeError)
    expect(query).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })
  it('classifies invalid postal data as permanent before any persistence', async () => {
    const invalid = { ...row, ban_enrich_postal: { status: 'matched', codes: [], labels: {} } }
    await expect(run([invalid])).rejects.toBeInstanceOf(InvalidBalError)
    expect(query).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })
  it.each(['-1', '1.5', '100000', '0b11', '0x1869F', ' \t+0X1869f', '99999suffix'])(
    'rejects malformed or out-of-range number %s before writing',
    async (numero) => {
      await expect(run([{ ...row, numero }])).rejects.toThrow('Numéro BAL invalide')
      expect(query).not.toHaveBeenCalled()
      expect(publish).not.toHaveBeenCalled()
    },
  )
  it('keeps a decimal sentinel with leading zeroes as a toponym', async () => {
    await run([{ ...row, numero: '099999' }])
    expect(publish.mock.calls[0][0].addresses).toEqual({})
  })
})

describe('durable stage resumption', () => {
  beforeEach(() => {
    query.mockReset().mockImplementation(async (sql: string) => ({
      rows: sql.startsWith('SELECT id FROM ban.district')
        ? [{ id: row.id_ban_commune }]
        : sql.startsWith('SELECT key FROM ban.writer_partition')
          ? [{ key: 'cog:96001' }, { key: `id:${row.id_ban_commune}` }]
          : [],
      rowCount: 1,
    }))
  })
  it('skips PostgreSQL writes after a committed stage and completes MongoDB', async () => {
    publish.mockReset().mockResolvedValue(undefined)
    const progress = {
      client: { query, release } as unknown as import('pg').PoolClient,
      deposit: {
        id: 'resume',
        rank: '3',
        fingerprint: 'f'.repeat(64),
        postgres_done: true,
        with_ids: true,
        completed: false,
        retry_count: 1,
        disposition: 'ready' as const,
        due_at: null,
      },
    }
    await query.withImplementation(
      async () => ({ rows: [], rowCount: 0 }),
      async () => {
        await expect(
          persistBal(pool, { id: 'resume', rows: [row] }, publish, progress),
        ).rejects.toThrow('Rang de publication')
        expect(publish).not.toHaveBeenCalled()
      },
    )
    await persistBal(pool, { id: 'resume', rows: [row] }, publish, progress)
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban.'))).toBe(false)
    expect(publish).toHaveBeenCalledOnce()
    expect(query).toHaveBeenCalledWith('UPDATE ban.writer_deposit SET completed=true WHERE id=$1', [
      'resume',
    ])
  })
  it('refuses an older incomplete deposit after a newer applied partition', async () => {
    query.mockReset().mockResolvedValue({ rows: [], rowCount: 1 })
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('writer_partition') ? [{}] : [],
    }))
    publish.mockReset()
    await expect(
      persistBal(pool, { id: 'old', rows: [row] }, publish, {
        client: { query, release } as unknown as import('pg').PoolClient,
        deposit: {
          id: 'old',
          rank: '1',
          fingerprint: 'f'.repeat(64),
          postgres_done: true,
          with_ids: true,
          completed: false,
          retry_count: 1,
          disposition: 'ready',
          due_at: null,
        },
      }),
    ).rejects.toThrow('plus récente')
    expect(publish).not.toHaveBeenCalled()
    expect(query.mock.calls.some(([sql]) => sql === 'BEGIN')).toBe(false)
  })
  it('keeps the recorded fallback decision and rechecks history before resumed publication', async () => {
    publish.mockReset().mockResolvedValue(undefined)
    const progress = {
      client: { query, release } as unknown as import('pg').PoolClient,
      deposit: {
        id: 'fallback-resume',
        rank: '1',
        fingerprint: 'f'.repeat(64),
        postgres_done: true,
        with_ids: false,
        completed: false,
        retry_count: 1,
        disposition: 'ready' as const,
        due_at: null,
      },
    }
    await persistBal(pool, { id: 'fallback-resume', rows: [row] }, publish, progress)
    expect(publish.mock.calls[0][1]).toBe(false)
    expect(query.mock.calls.some(([sql]) => sql.includes('WITH districts'))).toBe(true)
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ban.'))).toBe(false)
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH districts')) throw new Error('Synthetic history outage')
      return { rows: [] }
    })
    publish.mockClear()
    await expect(
      persistBal(pool, { id: 'fallback-resume', rows: [row] }, publish, progress),
    ).rejects.toThrow('history outage')
    expect(publish).not.toHaveBeenCalled()
  })
})
