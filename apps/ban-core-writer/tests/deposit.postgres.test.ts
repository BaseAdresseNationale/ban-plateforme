import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { withDeposit } from '../src/deposit.js'
import { persistBal } from '../src/persistBal.js'

const enabled = process.env.RUN_BAN_WRITER_POSTGRES_TESTS === '1'
const pool = enabled ? new Pool({ connectionString: process.env.PG_URL, max: 6 }) : undefined
const row = { commune_insee: '96991', commune_nom: 'Fictive', voie_nom: 'Fictive', numero: '0' }
const complete = {
  ...row,
  id_ban_commune: '00000000-0000-4000-8000-000000099001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000099002',
  id_ban_adresse: '00000000-0000-4000-8000-000000099003',
}

describe.skipIf(!enabled)('PostgreSQL durable writer receipts', () => {
  beforeAll(async () => {
    const url = new URL(process.env.PG_URL ?? '')
    expect(['localhost', '127.0.0.1']).toContain(url.hostname)
    expect(url.pathname).toBe('/ban_writer_rules_tmp')
    expect(url.username).toBe('bal_test')
    const result = await pool!.query(`SELECT current_database() AS db,
      shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)
    expect(result.rows[0]).toEqual({
      db: 'ban_writer_rules_tmp',
      marker: 'BAN isolated writer test',
    })
  })
  afterAll(async () => {
    await pool?.end()
  })
  const run = (id: string, rows = [row], publish = vi.fn().mockResolvedValue(undefined)) =>
    withDeposit(pool!, { id, rows }, (progress) =>
      persistBal(pool!, { id, rows }, publish, progress),
    )

  it('resumes after commit without rewriting PostgreSQL, including after final marking', async () => {
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
      .mockResolvedValue(undefined)
    await expect(run('pg-resume', [complete], publish)).rejects.toThrow('Mongo crash')
    const before = await pool!.query('SELECT "updateDate" FROM ban.address WHERE id=$1', [
      complete.id_ban_adresse,
    ])
    expect(
      (
        await pool!.query('SELECT postgres_done, completed FROM ban.writer_deposit WHERE id=$1', [
          'pg-resume',
        ])
      ).rows[0],
    ).toEqual({ postgres_done: true, completed: false })
    await run('pg-resume', [complete], publish)
    await run('pg-resume', [complete], publish)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(
      (
        await pool!.query('SELECT "updateDate" FROM ban.address WHERE id=$1', [
          complete.id_ban_adresse,
        ])
      ).rows,
    ).toEqual(before.rows)
    await expect(run('pg-resume', [{ ...complete, numero: '12' }])).rejects.toThrow(
      'contenu différent',
    )
  })
  it('refuses late A after B without using a technical receipt as lifecycle history', async () => {
    const rows = [{ ...row, commune_insee: '96992' }]
    await expect(
      run('old-A', rows, vi.fn().mockRejectedValue(new Error('Mongo unavailable'))),
    ).rejects.toThrow()
    await run('new-B', [{ ...rows[0], numero: '12' }])
    const publish = vi.fn()
    await expect(run('old-A', rows, publish)).rejects.toThrow('plus récente')
    expect(publish).not.toHaveBeenCalled()
    const receipts = await pool!.query(
      'SELECT rank FROM ban.writer_deposit WHERE id=ANY($1) ORDER BY rank',
      [['old-A', 'new-B']],
    )
    expect(BigInt(receipts.rows[0].rank)).toBeLessThan(BigInt(receipts.rows[1].rank))
    expect(
      (
        await pool!.query(
          "SELECT count(*)::int AS n FROM ban.district WHERE meta->'insee'->>'cog'='96992'",
        )
      ).rows[0].n,
    ).toBe(0)
  })
  it('rolls back the stage receipt together with business writes', async () => {
    const invalid = {
      ...complete,
      commune_insee: '96993',
      id_ban_commune: '00000000-0000-4000-8000-000000099011',
      id_ban_toponyme: '00000000-0000-4000-8000-000000099012',
      id_ban_adresse: 'invalid',
    }
    await expect(run('rollback', [invalid])).rejects.toThrow()
    expect(
      (await pool!.query('SELECT postgres_done FROM ban.writer_deposit WHERE id=$1', ['rollback']))
        .rows[0].postgres_done,
    ).toBe(false)
    expect(
      (await pool!.query('SELECT id FROM ban.district WHERE id=$1', [invalid.id_ban_commune])).rows,
    ).toEqual([])
  })
})
