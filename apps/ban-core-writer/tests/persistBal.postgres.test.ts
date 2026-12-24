import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { BalLifecycleRegressionError, persistBal } from '../src/persistBal.js'

assert.equal(process.env.RUN_BAN_WRITER_POSTGRES_TESTS, '1', 'Intégration PostgreSQL opt-in')
const url = new URL(process.env.PG_URL ?? '')
assert.ok(['localhost', '127.0.0.1'].includes(url.hostname))
assert.equal(url.pathname, '/ban_writer_rules_tmp')
assert.equal(url.username, 'bal_test')
assert.equal(url.search, '?schema=ban')
const pool = new Pool({
  connectionString: url.toString(),
  max: 6,
  options: '-c statement_timeout=10000 -c lock_timeout=5000',
})
let sequence = 0
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
function fixture() {
  const n = ++sequence
  return {
    id_ban_commune: id(n * 10),
    id_ban_toponyme: id(n * 10 + 1),
    id_ban_adresse: id(n * 10 + 2),
    commune_insee: `96${String(n).padStart(3, '0')}`,
    commune_nom: 'Commune fictive',
    voie_nom: 'Voie fictive',
    numero: '12',
  }
}
type Row = ReturnType<typeof fixture>
async function registered() {
  const row = fixture()
  await pool.query(
    `INSERT INTO ban.district (id,labels,"updateDate",meta) VALUES ($1,'{}',now(),$2)`,
    [row.id_ban_commune, { insee: { cog: row.commune_insee, source: 'official' } }],
  )
  return row
}
const run = (row: Row, publish = vi.fn().mockResolvedValue(undefined)) =>
  persistBal(pool, { id: 'synthetic-bal', rows: [row] }, publish)
const emptyIds = (row: Row) => ({
  ...row,
  id_ban_commune: '',
  id_ban_toponyme: '',
  id_ban_adresse: '',
})

beforeAll(async () => {
  const {
    rows: [identity],
  } = await pool.query(`SELECT current_database() AS db,
    shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)
  expect(identity).toEqual({ db: 'ban_writer_rules_tmp', marker: 'BAN isolated writer test' })
  const { rows } = await pool.query('SELECT count(*)::int AS count FROM ban.district')
  expect(rows[0].count).toBe(0)
  // Trigger de référence réservé aux tests : aucune fonction de production n'est modifiée.
  const support = readFileSync(
    new URL('../../../packages/prisma-client/tests/support/export-schema.sql', import.meta.url),
    'utf8',
  )
  await pool.query(
    support.slice(
      support.indexOf('CREATE OR REPLACE FUNCTION public.historisation()'),
      support.indexOf('CREATE OR REPLACE FUNCTION ban.dept_code_from_cog'),
    ),
  )
})
afterAll(() => pool.end())

describe('isolated PostgreSQL BAL rules', () => {
  it('stores NULL separately from zero and preserves both in temporal history', async () => {
    const row = { ...(await registered()), numero: '' }
    await run(row)
    expect(
      (await pool.query('SELECT number FROM ban.address WHERE id=$1', [row.id_ban_adresse])).rows,
    ).toEqual([{ number: null }])
    await run({ ...row, numero: '0' })
    expect(
      (await pool.query('SELECT number FROM ban.address WHERE id=$1', [row.id_ban_adresse])).rows,
    ).toEqual([{ number: 0 }])
    expect(
      (await pool.query('SELECT number FROM ban.address_h WHERE id=$1', [row.id_ban_adresse])).rows,
    ).toEqual([{ number: null }])
    await run({ ...row, numero: '' })
    expect(
      (
        await pool.query(
          'SELECT number FROM ban.address_h WHERE id=$1 ORDER BY lower(range_validity)',
          [row.id_ban_adresse],
        )
      ).rows,
    ).toEqual([{ number: null }, { number: 0 }])
  })
  it('does not create new history on an identical delivery', async () => {
    const row = await registered()
    await run(row)
    await run(row)
    const { rows } = await pool.query(
      'SELECT count(*)::int AS count FROM ban.address_h WHERE id=$1',
      [row.id_ban_adresse],
    )
    expect(rows[0].count).toBe(0)
  })
  it.each(['', '99999'])('writes C/T without any address for number %s', async (numero) => {
    const row = { ...(await registered()), numero, id_ban_adresse: '' }
    await run(row)
    expect(
      (await pool.query('SELECT id FROM ban.common_toponym WHERE id=$1', [row.id_ban_toponyme]))
        .rows,
    ).toHaveLength(1)
    expect(
      (await pool.query('SELECT id FROM ban.address WHERE "districtID"=$1', [row.id_ban_commune]))
        .rows,
    ).toEqual([])
  })
  it('ignores a provided address ID with 99999', async () => {
    const row = { ...(await registered()), numero: '99999' }
    await run(row)
    expect(
      (await pool.query('SELECT id FROM ban.address WHERE id=$1', [row.id_ban_adresse])).rows,
    ).toEqual([])
  })
  it('allows fallback for an administrative district with no prior BAL', async () => {
    const row = fixture()
    await pool.query(
      `INSERT INTO ban.district (id,labels,"updateDate",meta)
      VALUES ($1,'{}',now(),$2)`,
      [row.id_ban_commune, { insee: { cog: row.commune_insee } }],
    )
    const publish = vi.fn()
    await run(emptyIds(row), publish)
    expect(publish.mock.calls[0][1]).toBe(false)
  })
  it('refuses fallback after a successful import without modifying the current data', async () => {
    const row = await registered()
    await run(row)
    const publish = vi.fn()
    await expect(run(emptyIds(row), publish)).rejects.toBeInstanceOf(BalLifecycleRegressionError)
    expect(publish).not.toHaveBeenCalled()
    expect(
      (await pool.query('SELECT number FROM ban.address WHERE id=$1', [row.id_ban_adresse])).rows,
    ).toEqual([{ number: 12 }])
  })
  it('also recognizes a registered commune by its supplied ID when the COG differs', async () => {
    const row = await registered()
    await run(row)
    await expect(
      run({ ...row, commune_insee: '96990', id_ban_adresse: '' }),
    ).rejects.toBeInstanceOf(BalLifecycleRegressionError)
  })

  it('recognizes a previously integrated commune with a padded stored COG', async () => {
    const row = fixture()
    const storedCog = ` \t${row.commune_insee}\u00a0`
    await pool.query(
      `INSERT INTO ban.district (id, labels, "updateDate", meta, config)
       VALUES ($1, '{}', now(), $2, '{"balLifecycle":true}')`,
      [row.id_ban_commune, { insee: { cog: storedCog } }],
    )
    const publish = vi.fn()
    await expect(run(emptyIds(row), publish)).rejects.toBeInstanceOf(BalLifecycleRegressionError)
    expect(publish).not.toHaveBeenCalled()
    const { rows } = await pool.query(
      "SELECT meta->'insee'->>'cog' AS cog FROM ban.district WHERE id=$1",
      [row.id_ban_commune],
    )
    expect(rows).toEqual([{ cog: storedCog }])
  })

  it('detects an older toponym integration even without the new durable flag', async () => {
    const row = await registered()
    await run({ ...row, numero: '99999' })
    await pool.query('UPDATE ban.district SET config=NULL WHERE id=$1', [row.id_ban_commune])
    await expect(run(emptyIds(row))).rejects.toBeInstanceOf(BalLifecycleRegressionError)
  })
  it('keeps regression protection after PostgreSQL succeeds and MongoDB fails', async () => {
    const row = await registered()
    await expect(
      run(row, vi.fn().mockRejectedValue(new Error('Mongo unavailable'))),
    ).rejects.toThrow('Mongo unavailable')
    await expect(run(emptyIds(row))).rejects.toBeInstanceOf(BalLifecycleRegressionError)
    await run(row)
  })
  it('rolls back all new objects for an invalid secondary parent', async () => {
    const row = await registered()
    await expect(
      persistBal(
        pool,
        { id: 'synthetic-bal', rows: [{ ...row, id_ban_toponymes_secondaires: id(999999) }] },
        vi.fn(),
      ),
    ).rejects.toThrow('Parent BAN absent ou inactif')
    expect(
      (await pool.query('SELECT id FROM ban.common_toponym WHERE id=$1', [row.id_ban_toponyme]))
        .rows,
    ).toEqual([])
    expect(
      (
        await pool.query(
          "SELECT id FROM ban.district WHERE id=$1 AND config->>'balLifecycle'='true'",
          [row.id_ban_commune],
        )
      ).rows,
    ).toEqual([])
  })
  it('does not create a missing district or rewrite official INSEE data', async () => {
    const row = fixture()
    const publish = vi.fn()
    await expect(run(row, publish)).rejects.toThrow('Commune absente')
    expect(
      (await pool.query('SELECT id FROM ban.district WHERE id=$1', [row.id_ban_commune])).rows,
    ).toEqual([])
    const known = await registered()
    await run(known)
    await expect(run({ ...known, commune_insee: '96998' }, publish)).rejects.toThrow('code INSEE')
    expect(publish).not.toHaveBeenCalled()
    expect(
      (
        await pool.query("SELECT meta->'insee' AS official FROM ban.district WHERE id=$1", [
          known.id_ban_commune,
        ])
      ).rows,
    ).toEqual([{ official: { cog: known.commune_insee, source: 'official' } }])
  })
  it('does not reactivate an inactive parent', async () => {
    const row = await registered()
    await run(row)
    await pool.query('UPDATE ban.common_toponym SET "isActive"=false WHERE id=$1', [
      row.id_ban_toponyme,
    ])
    await expect(run(row)).rejects.toThrow('Parent BAN absent ou inactif')
    expect(
      (
        await pool.query('SELECT "isActive" FROM ban.common_toponym WHERE id=$1', [
          row.id_ban_toponyme,
        ])
      ).rows,
    ).toEqual([{ isActive: false }])
  })
  it('accepts an active secondary parent belonging to another commune', async () => {
    const first = await registered()
    const second = await registered()
    await run(first)
    await persistBal(
      pool,
      {
        id: 'synthetic-bal',
        rows: [{ ...second, id_ban_toponymes_secondaires: first.id_ban_toponyme }],
      },
      vi.fn(),
    )
    const { rows } = await pool.query(
      'SELECT "secondaryCommonToponymIDs" FROM ban.address WHERE id=$1',
      [second.id_ban_adresse],
    )
    expect(rows[0].secondaryCommonToponymIDs).toEqual([first.id_ban_toponyme])
  })

  it('serializes fallback and complete publication for the same commune', async () => {
    const row = await registered()
    let start!: () => void
    let finish!: () => void
    const started = new Promise<void>((resolve) => {
      start = resolve
    })
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })
    const order: string[] = []
    const fallback = run(
      emptyIds(row),
      vi.fn(async () => {
        order.push('fallback')
        start()
        await finished
      }),
    )
    await started
    const complete = run(
      row,
      vi.fn(async () => {
        order.push('complete')
      }),
    )
    // L'observation porte sur le verrou réel, sans temporisation arbitraire.
    const { rows } = await pool.query(
      "SELECT count(*)::int AS count FROM pg_locks WHERE locktype='advisory' AND granted",
    )
    expect(rows[0].count).toBeGreaterThan(0)
    finish()
    await Promise.all([fallback, complete])
    expect(order).toEqual(['fallback', 'complete'])
    await expect(run(emptyIds(row))).rejects.toBeInstanceOf(BalLifecycleRegressionError)
  })
})
