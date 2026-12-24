import { randomBytes } from 'node:crypto'

import { type Db, MongoClient } from 'mongodb'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { BalMessage } from '@ban/rabbitmq'

import { type DepositProgress, withDeposit } from '../src/deposit.js'
import { createMongoPublication, publicationCollections as names } from '../src/mongoPublication.js'
import { persistBal } from '../src/persistBal.js'
import { readMongoPublication } from '../src/readMongoPublication.js'

const enabled = process.env.RUN_BAN_WRITER_PUBLICATION_TESTS === '1'
const prefix = `ban_writer_chain_${randomBytes(6).toString('hex')}_`
const databases: Db[] = []

describe.skipIf(!enabled)('canonical PostgreSQL to standalone MongoDB publication', () => {
  let pool: Pool
  let client: MongoClient
  let sequence = 0
  beforeAll(async () => {
    const pg = new URL(process.env.PG_URL ?? '')
    const mongo = new URL(process.env.WRITER_TEST_MONGO_URL ?? '')
    expect(pg.hostname).toBe('127.0.0.1')
    expect(pg.pathname).toBe('/ban_writer_publication_tmp')
    expect(pg.username).toBe('bal_test')
    expect(mongo.hostname).toBe('127.0.0.1')
    expect(mongo.port).not.toBe('27017')
    pool = new Pool({ connectionString: pg.toString(), max: 6 })
    const identity = await pool.query(`SELECT current_database() AS db,
      shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)
    expect(identity.rows[0]).toEqual({
      db: 'ban_writer_publication_tmp',
      marker: 'BAN isolated writer publication test',
    })
    expect((await pool.query('SELECT count(*)::int AS n FROM ban.district')).rows[0].n).toBe(0)
    client = new MongoClient(mongo.toString())
    await client.connect()
  })
  afterAll(async () => {
    for (const db of databases) {
      if (!db.databaseName.startsWith(prefix)) throw new Error('Unowned test database')
      await db.dropDatabase()
    }
    await client?.close()
    await pool?.end()
  })
  async function setup() {
    const n = ++sequence
    const db = client.db(`${prefix}${n}`)
    databases.push(db)
    const original = db.collection.bind(db)
    const handles = new Map<string, ReturnType<Db['collection']>>()
    vi.spyOn(db, 'collection').mockImplementation((name: string, options) => {
      if (!handles.has(name)) handles.set(name, original(name, options))
      return handles.get(name) as ReturnType<Db['collection']>
    })
    const store = createMongoPublication(db)
    await store.initialize()
    const id = (suffix: number) =>
      `00000000-0000-4000-8000-${String(800000 + n * 10 + suffix).padStart(12, '0')}`
    const row = {
      commune_insee: `968${String(n).padStart(2, '0')}`,
      commune_nom: 'Fictive',
      voie_nom: 'Fictive',
      numero: '0',
      id_ban_commune: id(1),
      id_ban_toponyme: id(2),
      id_ban_adresse: id(3),
    }
    await pool.query(
      `INSERT INTO ban.district (id,labels,"updateDate",meta) VALUES ($1,'{}',now(),$2)`,
      [row.id_ban_commune, { insee: { cog: row.commune_insee } }],
    )
    const message = (suffix: string, withIds = true): BalMessage => ({
      id: `${prefix}${n}-${suffix}`,
      rows: [
        {
          ...row,
          ...(withIds ? {} : { id_ban_commune: '', id_ban_toponyme: '', id_ban_adresse: '' }),
        },
      ],
    })
    const run = (input: BalMessage, configureFault?: (progress: DepositProgress) => void) =>
      withDeposit(pool, input, async (progress) => {
        configureFault?.(progress)
        await persistBal(
          pool,
          input,
          (objects, withIds) => store.publish(progress.deposit, objects, withIds),
          progress,
        )
      })
    return { db, store, row, message, run }
  }
  it('resumes MongoDB after the PostgreSQL commit without repeating business writes', async () => {
    const { db, store, row, message, run } = await setup()
    const input = message('after-pg')
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
    await expect(run(input)).rejects.toThrow('Mongo crash')
    const before = await pool.query('SELECT "updateDate" FROM ban.address WHERE id=$1', [
      row.id_ban_adresse,
    ])
    expect(
      (
        await pool.query('SELECT postgres_done, completed FROM ban.writer_deposit WHERE id=$1', [
          input.id,
        ])
      ).rows[0],
    ).toEqual({ postgres_done: true, completed: false })
    expect(await store.manifest(row.commune_insee)).toBeNull()
    fault.mockRestore()
    await run(input)
    expect(
      (await pool.query('SELECT "updateDate" FROM ban.address WHERE id=$1', [row.id_ban_adresse]))
        .rows,
    ).toEqual(before.rows)
    expect((await store.readActive(row.commune_insee))?.addresses[0].number).toBe('0')
  })
  it('rejects an unverified code and blocks a late retry after a newer deposit', async () => {
    const { db, store, row, message, run } = await setup()
    const original = message('stale')
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic preparation failure'))
    await expect(run(original)).rejects.toThrow('preparation failure')
    fault.mockRestore()
    const currentCog = '96999'
    await pool.query('UPDATE ban.district SET meta=$2 WHERE id=$1', [
      row.id_ban_commune,
      { insee: { cog: currentCog } },
    ])
    // Un nouveau dépôt avec l’ancien code reste refusé avant validation.
    await expect(run(message('unverified'))).rejects.toThrow('code INSEE modifié')
    const replacement = message('recalculated')
    replacement.rows[0].commune_insee = currentCog
    await expect(run({ ...replacement, id: original.id })).rejects.toThrow('contenu différent')
    await run(replacement)
    expect(await store.manifest(row.commune_insee)).toBeNull()
    expect((await store.readActive(currentCog))?.addresses).toHaveLength(1)
    const receipts = await pool.query(
      'SELECT postgres_done, completed FROM ban.writer_deposit WHERE id IN ($1,$2) ORDER BY rank',
      [original.id, replacement.id],
    )
    expect(receipts.rows).toEqual([
      { postgres_done: true, completed: false },
      { postgres_done: true, completed: true },
    ])
    await expect(run(original)).rejects.toThrow('dépassé')
  })
  it('finishes the approved snapshot after a code change and retires it only on a new publication', async () => {
    const { db, store, row, message, run } = await setup()
    const original = message('approved')
    original.rows[0] = {
      ...original.rows[0],
      ban_enrich_ban_target_keys_address: ['synthetic-original'],
      ban_enrich_postal: { status: 'matched', codes: ['96001'], labels: { '96001': 'FICTIVE' } },
    }
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
    await expect(run(original)).rejects.toThrow('Mongo crash')
    fault.mockRestore()
    const receipt = async () =>
      (
        await pool.query(
          'SELECT rank, fingerprint, completed FROM ban.writer_deposit WHERE id=$1',
          [original.id],
        )
      ).rows[0]
    const before = await receipt()
    const address = async () =>
      (
        await pool.query('SELECT xmin::text AS revision FROM ban.address WHERE id=$1', [
          row.id_ban_adresse,
        ])
      ).rows
    const saved = await address()
    const next = message('voluntary')
    next.rows[0].commune_insee = '96972'
    await pool.query('UPDATE ban.district SET meta=$2 WHERE id=$1', [
      row.id_ban_commune,
      { insee: { cog: next.rows[0].commune_insee } },
    ])
    await expect(run({ ...next, id: original.id })).rejects.toThrow('contenu différent')
    const manifests = db.collection(names.manifests)
    const insert = manifests.insertOne.bind(manifests)
    const activation = vi.spyOn(manifests, 'insertOne').mockImplementationOnce(async (...args) => {
      const other = await pool.connect()
      try {
        await other.query('BEGIN')
        await other.query("SET LOCAL lock_timeout = '250ms'")
        await expect(
          other.query(
            `INSERT INTO ban.district(id,labels,"updateDate",meta) VALUES($1,'{}',now(),$2)`,
            ['00000000-0000-4000-8000-000000999075', { insee: { cog: row.commune_insee } }],
          ),
        ).rejects.toMatchObject({ code: '55P03' })
      } finally {
        await other.query('ROLLBACK')
        other.release()
      }
      return insert(...args)
    })
    await run(original)
    expect(activation).toHaveBeenCalledOnce()
    activation.mockRestore()
    await run(original)
    expect(await receipt()).toEqual({ ...before, completed: true })
    expect(await address()).toEqual(saved)
    expect(
      (
        await pool.query("SELECT meta->'insee'->>'cog' AS cog FROM ban.district WHERE id=$1", [
          row.id_ban_commune,
        ])
      ).rows,
    ).toEqual([{ cog: '96972' }])
    expect((await store.readActive(row.commune_insee))?.addresses[0].meta.insee.cog).toBe(
      row.commune_insee,
    )
    expect((await store.readActive(row.commune_insee))?.addresses[0].meta).toMatchObject({
      ban: { targetKeys: ['synthetic-original'] },
      laPoste: { codePostal: ['96001'] },
    })
    expect(await store.manifest('96972')).toBeNull()

    await db
      .collection('addresses')
      .insertOne({ meta: { insee: { cog: row.commune_insee } }, number: 'legacy' })
    const prepare = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic preparation failure'))
    await expect(run(next)).rejects.toThrow('preparation failure')
    prepare.mockRestore()
    expect((await store.manifest(row.commune_insee))?.rank).toEqual(before.rank)
    await run(next)
    expect(await store.manifest(row.commune_insee)).toBeNull()
    expect((await readMongoPublication(db, row.commune_insee)).addresses).toEqual([])
    expect((await store.readActive('96972'))?.addresses).toHaveLength(1)
    await run(original)
    expect(await store.readActive(row.commune_insee)).toBeNull()
  })
  it('refuses to publish a frozen code reassigned to another active district', async () => {
    const { db, store, row, message, run } = await setup()
    const original = message('reassigned')
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
    await expect(run(original)).rejects.toThrow('Mongo crash')
    fault.mockRestore()
    await pool.query('UPDATE ban.district SET meta=$2 WHERE id=$1', [
      row.id_ban_commune,
      { insee: { cog: '96974' } },
    ])
    await pool.query(
      `INSERT INTO ban.district(id,labels,"updateDate",meta) VALUES($1,'{}',now(),$2)`,
      ['00000000-0000-4000-8000-000000999074', { insee: { cog: row.commune_insee } }],
    )
    await expect(run(original)).rejects.toThrow('réattribué')
    expect(await store.manifest(row.commune_insee)).toBeNull()
  })
  it('keeps blocking an inactive district on a validated retry', async () => {
    const { db, store, row, message, run } = await setup()
    const original = message('inactive')
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
    await expect(run(original)).rejects.toThrow('Mongo crash')
    fault.mockRestore()
    await pool.query('UPDATE ban.district SET "isActive"=false WHERE id=$1', [row.id_ban_commune])
    await expect(run(original)).rejects.toThrow('inactive')
    expect(await store.manifest(row.commune_insee)).toBeNull()
  })
  it('recognizes activation after a crash before final marking and does not republish', async () => {
    const { db, store, row, message, run } = await setup()
    const input = message('after-switch')
    await expect(
      run(input, (progress) => {
        const query = progress.client.query.bind(progress.client)
        let failFinal = true
        vi.spyOn(progress.client, 'query').mockImplementation((...args: unknown[]) => {
          if (
            typeof args[0] === 'string' &&
            args[0].startsWith('UPDATE ban.writer_deposit SET completed') &&
            failFinal
          ) {
            failFinal = false
            return Promise.reject(new Error('Synthetic final marking crash'))
          }
          return Reflect.apply(query, progress.client, args)
        })
      }),
    ).rejects.toThrow('final marking')
    const active = await store.manifest(row.commune_insee)
    expect(active).not.toBeNull()
    await pool.query('UPDATE ban.district SET meta=$2 WHERE id=$1', [
      row.id_ban_commune,
      { insee: { cog: '96973' } },
    ])
    await run(input)
    expect(await store.manifest(row.commune_insee)).toEqual(active)
    expect(await db.collection(names.versions).countDocuments()).toBe(1)
    expect(
      (await pool.query('SELECT completed FROM ban.writer_deposit WHERE id=$1', [input.id])).rows[0]
        .completed,
    ).toBe(true)
  })
  it('keeps canonical refusal ahead of every projection and supports no-ID to ID transition', async () => {
    const { db, store, row, message, run } = await setup()
    await db
      .collection('addresses')
      .insertOne({ meta: { insee: { cog: row.commune_insee } }, number: 'legacy' })
    const inherited = await readMongoPublication(db, row.commune_insee)
    expect(inherited.mode).toBe('legacy')
    expect(inherited.complete).toBe(false)
    expect(inherited.addresses[0].number).toBe('legacy')
    await run(message('without-ids', false))
    const fallback = await readMongoPublication(db, row.commune_insee)
    expect(fallback.mode).toBe('versioned')
    expect(JSON.stringify(fallback.addresses)).not.toContain('00000000-0000')
    await run(message('with-ids'))
    const active = await store.manifest(row.commune_insee)
    await expect(run(message('regression', false))).rejects.toThrow('Ban-ID manquent')
    expect(await store.manifest(row.commune_insee)).toEqual(active)
    expect(await db.collection(names.versions).countDocuments()).toBe(2)
    expect(await db.collection('addresses').countDocuments()).toBe(1)
    expect((await readMongoPublication(db, row.commune_insee)).addresses[0].id).toBe(
      row.id_ban_adresse,
    )
  })
  it('persists and publishes one COG while keeping the received message identity', async () => {
    const { db, row, message, run } = await setup()
    const input = message('padded-cog')
    const padded = ` \t${row.commune_insee}\u00a0`
    input.rows[0] = { ...input.rows[0], commune_insee: padded, long: '2' }
    input.rows.push({ ...row, long: '3' })
    await run(input)
    await run(input)
    expect(input.rows[0].commune_insee).toBe(padded)
    expect(
      (
        await pool.query("SELECT meta->'insee'->>'cog' AS cog FROM ban.district WHERE id=$1", [
          row.id_ban_commune,
        ])
      ).rows,
    ).toEqual([{ cog: row.commune_insee }])
    expect(
      (
        await pool.query(
          `SELECT key FROM ban.writer_partition
           WHERE rank=(SELECT rank FROM ban.writer_deposit WHERE id=$1) AND key LIKE 'cog:%'`,
          [input.id],
        )
      ).rows,
    ).toEqual([{ key: `cog:${row.commune_insee}` }])
    const active = await readMongoPublication(db, row.commune_insee)
    expect(active.mode).toBe('versioned')
    expect(await readMongoPublication(db, padded)).toEqual(active)
    expect(await db.collection(names.manifests).countDocuments()).toBe(1)
    expect(await db.collection(names.versions).countDocuments()).toBe(1)
    expect(active.addresses).toHaveLength(1)
    expect(active.addresses[0].positions).toHaveLength(2)
    await expect(
      run({
        ...input,
        rows: [{ ...input.rows[0], commune_insee: row.commune_insee }, input.rows[1]],
      }),
    ).rejects.toThrow('contenu différent')
    const fallback = message('padded-fallback', false)
    fallback.rows[0].commune_insee = padded
    await expect(run(fallback)).rejects.toThrow('Ban-ID manquent')
    expect(await readMongoPublication(db, row.commune_insee)).toEqual(active)
  })
  it('prevents late A from replacing B after A committed PostgreSQL but failed MongoDB', async () => {
    const { db, store, row, message, run } = await setup()
    const a = message('old-A')
    const fault = vi
      .spyOn(db.collection(names.documents), 'updateOne')
      .mockRejectedValueOnce(new Error('Synthetic preparation failure'))
    await expect(run(a)).rejects.toThrow('preparation failure')
    fault.mockRestore()
    const b = message('new-B')
    b.rows[0].numero = '12'
    await run(b)
    const active = await store.manifest(row.commune_insee)
    await expect(run(a)).rejects.toThrow('plus récente')
    expect(await store.manifest(row.commune_insee)).toEqual(active)
    expect((await store.readActive(row.commune_insee))?.addresses[0].number).toBe('12')
    expect(
      (await pool.query('SELECT number FROM ban.address WHERE id=$1', [row.id_ban_adresse])).rows[0]
        .number,
    ).toBe(12)
  })
})
