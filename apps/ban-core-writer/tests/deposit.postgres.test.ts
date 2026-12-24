import { EventEmitter } from 'node:events'

import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createWriterConsumer } from '../src/consumer.js'
import { withDeposit } from '../src/deposit.js'
import { relayLookup } from '../src/lookup/outbox.js'
import { fixtureRow } from '../src/lookup/test-support/fixture.js'
import { persistBal } from '../src/persistBal.js'
import { publications } from '../src/publications.js'

const enabled = process.env.RUN_BAN_WRITER_POSTGRES_TESTS === '1'
const pool = enabled ? new Pool({ connectionString: process.env.PG_URL, max: 6 }) : undefined
function database() {
  if (!pool) throw new Error('Intégration PostgreSQL désactivée')
  return pool
}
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
    const result = await database().query(`SELECT current_database() AS db,
      shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)
    expect(result.rows[0]).toEqual({
      db: 'ban_writer_rules_tmp',
      marker: 'BAN isolated writer test',
    })
  })
  afterAll(async () => {
    await pool?.end()
  })
  const register = (district: Pick<typeof complete, 'commune_insee' | 'id_ban_commune'>) =>
    database().query(
      `INSERT INTO ban.district (id,labels,"updateDate",meta) VALUES ($1,'{}',now(),$2)`,
      [district.id_ban_commune, { insee: { cog: district.commune_insee } }],
    )
  const run = (id: string, rows = [row], publish = vi.fn().mockResolvedValue(undefined)) =>
    withDeposit(database(), { id, rows }, (progress) =>
      persistBal(database(), { id, rows }, publish, progress),
    )

  it('resumes the same receipt when distinct Unicode keys are reordered', async () => {
    const unicodeRow = { ...row, commune_insee: '96990', é: 'first', 'e\u0301': 'second' }
    const reordered = { ...row, commune_insee: '96990', 'e\u0301': 'second', é: 'first' }
    const publish = vi.fn().mockResolvedValue(undefined)
    const find = () =>
      database().query('SELECT rank, fingerprint, completed FROM ban.writer_deposit WHERE id=$1', [
        'unicode',
      ])
    await run('unicode', [unicodeRow], publish)
    const before = (await find()).rows
    expect(before).toEqual([
      { rank: expect.any(String), fingerprint: expect.any(String), completed: true },
    ])
    await run('unicode', [reordered], publish)
    await expect(run('unicode', [{ ...reordered, é: 'changed' }], publish)).rejects.toThrow(
      'contenu différent',
    )
    expect((await find()).rows).toEqual(before)
    expect(publish).toHaveBeenCalledOnce()
  })

  it('resumes after commit without rewriting PostgreSQL, including after final marking', async () => {
    await register(complete)
    const publish = vi
      .fn()
      .mockRejectedValueOnce(new Error('Synthetic Mongo crash'))
      .mockResolvedValue(undefined)
    await expect(run('pg-resume', [complete], publish)).rejects.toThrow('Mongo crash')
    const before = await database().query('SELECT "updateDate" FROM ban.address WHERE id=$1', [
      complete.id_ban_adresse,
    ])
    expect(
      (
        await database().query(
          'SELECT postgres_done, completed FROM ban.writer_deposit WHERE id=$1',
          ['pg-resume'],
        )
      ).rows[0],
    ).toEqual({ postgres_done: true, completed: false })
    await run('pg-resume', [complete], publish)
    await run('pg-resume', [complete], publish)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(
      (
        await database().query('SELECT "updateDate" FROM ban.address WHERE id=$1', [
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
    const receipts = await database().query(
      'SELECT rank FROM ban.writer_deposit WHERE id=ANY($1) ORDER BY rank',
      [['old-A', 'new-B']],
    )
    expect(BigInt(receipts.rows[0].rank)).toBeLessThan(BigInt(receipts.rows[1].rank))
    expect(
      (
        await database().query(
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
    await expect(run('rollback', [invalid])).rejects.toThrow('Commune absente')
    expect(
      (
        await database().query('SELECT postgres_done FROM ban.writer_deposit WHERE id=$1', [
          'rollback',
        ])
      ).rows[0].postgres_done,
    ).toBe(false)
    expect(
      (await database().query('SELECT id FROM ban.district WHERE id=$1', [invalid.id_ban_commune]))
        .rows,
    ).toEqual([])
    await register(invalid)
    await expect(run('rollback-registered', [invalid])).rejects.toMatchObject({ code: '22P02' })
    expect(
      (
        await database().query(
          `SELECT postgres_done, config->>'balLifecycle' AS lifecycle
       FROM ban.writer_deposit r JOIN ban.district d ON d.id = $1 WHERE r.id = 'rollback-registered'`,
          [invalid.id_ban_commune],
        )
      ).rows,
    ).toEqual([{ postgres_done: false, lifecycle: null }])
    expect(
      (
        await database().query('SELECT id FROM ban.common_toponym WHERE id=$1', [
          invalid.id_ban_toponyme,
        ])
      ).rows,
    ).toEqual([])
  })
  it('atomically closes the deposit and relays its original rank independently of Rabbit outages', async () => {
    const message = { id: 'relay', rows: [fixtureRow()] }
    await register(message.rows[0])
    const mongo = vi
      .fn()
      .mockRejectedValueOnce(new Error('synthetic failure'))
      .mockResolvedValue(undefined)
    const save = () =>
      withDeposit(database(), message, (progress) =>
        persistBal(database(), message, mongo, progress, true),
      )
    const pending = async () =>
      (
        await database().query(
          'SELECT rank, attempts, due_at>now() AS delayed FROM ban.writer_lookup_outbox',
        )
      ).rows
    await expect(save()).rejects.toThrow('synthetic failure')
    expect(await pending()).toEqual([])
    await save()
    await save()
    expect(mongo).toHaveBeenCalledTimes(2)
    const [{ rank }] = await pending()
    const report = vi.fn()
    const broker = {
      config: {
        publications: {
          [publications.lookupAccepted]: {
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
        },
      },
      publish: vi.fn(async () => {
        const session = Object.assign(new EventEmitter(), { abort() {} })
        setImmediate(() => session.emit('return'))
        return session
      }),
    }
    const registerAccepted = vi.fn().mockResolvedValue(undefined)
    const relay = () => relayLookup(database(), broker, report, registerAccepted)
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await relay()).toBe(true)
      expect(await pending()).toEqual([{ rank, attempts: attempt, delayed: true }])
      expect(await relay()).toBe(false)
      await database().query('UPDATE ban.writer_lookup_outbox SET due_at=now() WHERE rank=$1', [
        rank,
      ])
    }
    expect(await relay()).toBe(false)
    expect(report).toHaveBeenLastCalledWith('lookup-relay-blocked')
    expect(
      (
        await database().query(
          'SELECT completed, retry_count, disposition FROM ban.writer_deposit WHERE rank=$1',
          [rank],
        )
      ).rows,
    ).toEqual([{ completed: true, retry_count: 0, disposition: 'ready' }])
    await database().query(
      'UPDATE ban.writer_lookup_outbox SET attempts=0 WHERE rank=$1 AND attempts=4',
      [rank],
    )
    broker.publish.mockImplementationOnce(async () => {
      const session = Object.assign(new EventEmitter(), { abort() {} })
      setImmediate(() => session.emit('success'))
      return session
    })
    expect((await Promise.all([relay(), relay()])).sort()).toEqual([false, true])
    expect(broker.publish).toHaveBeenCalledTimes(5)
    expect(registerAccepted).toHaveBeenCalledTimes(5)
    expect(registerAccepted).toHaveBeenCalledBefore(broker.publish)
    expect(registerAccepted.mock.calls[0][0]).toMatchObject({
      id: message.id,
      canonicalRank: Number(rank),
    })
    expect(broker.publish).toHaveBeenLastCalledWith(
      publications.lookupAccepted,
      expect.objectContaining({ id: message.id, canonicalRank: Number(rank) }),
      expect.anything(),
    )
    expect(await pending()).toEqual([])
    await save()
    expect(await pending()).toEqual([])
  })

  it('keeps the planned retry budget across connections and consumer restarts', async () => {
    const message = { id: 'durable-budget', rows: [{ ...row, commune_insee: '96994' }] }
    const broker = {
      config: {
        publications: Object.fromEntries(
          Object.values(publications).map((name) => [
            name,
            { confirm: true, options: { persistent: true, mandatory: true } },
          ]),
        ),
      },
      publish: async () => {
        const session = Object.assign(new EventEmitter(), { abort() {} })
        setImmediate(() => session.emit('success'))
        return session
      },
    }
    const process = vi.fn().mockRejectedValue(new Error('Synthetic technical outage'))
    for (let attempt = 0; attempt < 4; attempt++) {
      const consume = createWriterConsumer(database(), broker, process, {
        now: () => attempt * 30_000,
      })
      const ack = vi.fn()
      await consume(message, attempt, ack)
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    }
    expect(process).toHaveBeenCalledTimes(4)
    expect(
      (
        await database().query(
          'SELECT retry_count, disposition FROM ban.writer_deposit WHERE id=$1',
          [message.id],
        )
      ).rows[0],
    ).toEqual({ retry_count: 3, disposition: 'quarantine' })
  })

  it('protects the durable order across UUID spelling and commune-code changes', async () => {
    const upper = {
      ...row,
      commune_insee: '96988',
      id_ban_commune: '00000000-ABCD-4000-8000-000000099081',
      id_ban_toponyme: '00000000-0000-4000-8000-000000099082',
      id_ban_adresse: '00000000-0000-4000-8000-000000099083',
    }
    await register(upper)
    const old = { id: 'case-old-A', rows: [upper] }
    const newer = {
      id: 'case-new-B',
      rows: [
        { ...upper, commune_insee: '96989', id_ban_commune: upper.id_ban_commune.toLowerCase() },
      ],
    }
    const run = (message: typeof old, publish = vi.fn().mockResolvedValue(undefined)) =>
      withDeposit(database(), message, (progress) =>
        persistBal(database(), message, publish, progress),
      )
    await expect(
      run(old, vi.fn().mockRejectedValue(new Error('Synthetic publication outage'))),
    ).rejects.toThrow('publication outage')
    // Seule l'actualisation du référentiel modifie le code communal.
    await database().query(`UPDATE ban.district SET meta=$2 WHERE id=$1`, [
      upper.id_ban_commune,
      { insee: { cog: '96989' } },
    ])
    // Une BAL jamais validée ne bénéficie pas du reçu de l'autre dépôt.
    await expect(run({ ...old, id: 'case-unverified' })).rejects.toThrow('code INSEE modifié')
    const retry = vi.fn().mockRejectedValue(new Error('Synthetic second outage'))
    await expect(run(old, retry)).rejects.toThrow('second outage')
    expect(retry).toHaveBeenCalledOnce()
    await run(newer)
    const publish = vi.fn().mockResolvedValue(undefined)
    await expect(run(old, publish)).rejects.toThrow('plus récente')
    expect(publish).not.toHaveBeenCalled()
  })
})
