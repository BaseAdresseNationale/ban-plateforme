import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createDistrictReadRepository } from './repository.js'

// Contrat transversal : vraies requêtes SQL, types PostgreSQL et sérialisation des lectures.
// Aucun service n’est contacté tant que l’intégration n’est pas explicitement activée.
const enabled = process.env.RUN_DISTRICT_POSTGRES_TESTS === '1'
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const suffix = randomUUID().replaceAll('-', '').slice(0, 12)
const name = `ban-district-read-${suffix}`
const label = `district-read-${suffix}`
const database = `ban_district_test_${suffix}`
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`

interface DockerIdentity {
  Name: string
  Config: { Labels: Record<string, string> }
  Mounts: { Type: string; Destination: string }[]
  NetworkSettings: { Ports: { '5432/tcp': { HostIp: string; HostPort: string }[] } }
}

describe.skipIf(!enabled)('district PostgreSQL contract on a disposable container', () => {
  let container: string | undefined
  let pool: Pool | undefined
  const identity = (): DockerIdentity => JSON.parse(docker('inspect', container ?? ''))[0]

  beforeAll(async () => {
    const endpoint = docker(
      'context',
      'inspect',
      '--format',
      '{{(index .Endpoints "docker").Host}}',
    )
    if (process.env.DOCKER_HOST || !endpoint.startsWith('unix://')) {
      throw new Error('Disposable integration requires a local Docker socket')
    }
    docker('image', 'inspect', 'postgres:17-alpine')
    container = docker(
      'run',
      '--detach',
      '--pull=never',
      '--name',
      name,
      '--label',
      `ban.port-legacy-api=${label}`,
      '--mount',
      'type=tmpfs,destination=/var/lib/postgresql/data',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_USER=district_fixture',
      '--env',
      'POSTGRES_PASSWORD=fixture-only-password',
      '--env',
      `POSTGRES_DB=${database}`,
      'postgres:17-alpine',
    )
    if (!/^[a-f0-9]{64}$/.test(container)) throw new Error('Unexpected container identity')
    const inspected = identity()
    if (
      inspected.Name !== `/${name}` ||
      inspected.Config.Labels['ban.port-legacy-api'] !== label ||
      inspected.Mounts.some((mount) => mount.Type !== 'tmpfs')
    )
      throw new Error('Disposable resource identity mismatch')
    const binding = inspected.NetworkSettings.Ports['5432/tcp'][0]
    if (binding.HostIp !== '127.0.0.1') throw new Error('Non-loopback test binding refused')
    pool = new Pool({
      host: '127.0.0.1',
      port: Number(binding.HostPort),
      database,
      user: 'district_fixture',
      password: 'fixture-only-password',
      connectionTimeoutMillis: 500,
    })
    let ready = false
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      try {
        await pool.query('SELECT 1')
        ready = true
        break
      } catch {
        await delay(100)
      }
    }
    if (!ready) throw new Error('Disposable PostgreSQL did not become ready')
    const { rows } = await pool.query('SELECT current_database() AS database, current_user AS role')
    if (rows[0].database !== database || rows[0].role !== 'district_fixture') {
      throw new Error('Database identity mismatch before fixture creation')
    }
    // Schéma minimal de contrat ; aucune migration ou base existante n’est modifiée.
    await pool.query(`
      CREATE SCHEMA ban;
      CREATE TABLE ban.district (
        id uuid PRIMARY KEY, labels jsonb[] NOT NULL, "updateDate" timestamptz NOT NULL,
        config jsonb, meta jsonb, range_validity tstzrange, "isActive" boolean NOT NULL
      )`)
    await pool.query(`
      CREATE TABLE ban.common_toponym (id uuid PRIMARY KEY, "districtID" uuid REFERENCES ban.district(id), "isActive" boolean);
      CREATE TABLE ban.address (id uuid PRIMARY KEY, "districtID" uuid REFERENCES ban.district(id), "isActive" boolean)
    `)
    const seeds = [
      [id(96001), 'Principale fictive', '96001', true, true, '[2026-01-03T10:00:00Z,)'],
      [id(96002), 'Fictive B', '96002', false, true, '(,)'],
      [id(96003), 'Fictive A', '96003', false, true, null],
      [id(96004), 'Inactive fictive', '96001', true, false, 'empty'],
      ['aaaaaaaa-0000-4000-8000-000000096010', 'Autre fictive', '96010', true, true, null],
    ]
    for (const [uuid, text, cog, main, active, range] of seeds) {
      await pool.query(
        `INSERT INTO ban.district
        VALUES ($1, ARRAY[$2::jsonb], '2026-01-03T10:00:00Z', $3, $4, $5::tstzrange, $6)`,
        [
          uuid,
          JSON.stringify({ isoCode: 'fra', value: text }),
          JSON.stringify({ certificate: 'ALL' }),
          JSON.stringify({
            insee: { cog, mainCog: cog === '96010' ? cog : '96001', isMain: main },
          }),
          range,
          active,
        ],
      )
    }
    for (const [table, parent, flags] of [
      ['common_toponym', id(96001), [true, false]],
      ['address', id(96001), [true, true, false]],
      ['address', id(96004), [true]],
    ] as const) {
      for (let index = 0; index < flags.length; index++) {
        // Le nom de table provient exclusivement de cette liste statique de fixtures.
        await pool.query(`INSERT INTO ban.${table} VALUES ($1, $2, $3)`, [
          id(Number(parent.slice(-5)) * 10 + index),
          parent,
          flags[index],
        ])
      }
    }
  }, 30_000)

  afterAll(async () => {
    await pool?.end()
    if (!container) return
    const inspected = identity()
    if (inspected.Name !== `/${name}` || inspected.Config.Labels['ban.port-legacy-api'] !== label) {
      throw new Error('Refusing to clean an unrecognized container')
    }
    docker('rm', '--force', container)
  })

  const repository = () => {
    if (!pool) throw new Error('Disposable pool missing')
    return createDistrictReadRepository(pool)
  }

  it('finds main/delegated districts, including inactive, in the historical sort order', async () => {
    const districts = await repository().findByCog('96001')
    expect(districts.map((district) => district.id)).toEqual([
      id(96001),
      id(96003),
      id(96002),
      id(96004),
    ])
    expect(districts[3].isActive).toBe(false)
    expect(districts[0]).not.toHaveProperty('config')
    expect(districts[0]).not.toHaveProperty('range_validity')
    expect(districts[0]).not.toHaveProperty('hasRangeValidity')
    expect(JSON.parse(JSON.stringify(districts[0])).lastRecordDate).toBe('2026-01-03T10:00:00.000Z')
  })

  it('accepts PostgreSQL UUID spellings already supported by the historical reader', async () => {
    expect(await repository().findById(id(96001).replaceAll('-', ''))).toHaveProperty(
      'id',
      id(96001),
    )
    expect(await repository().findById(`{${id(96001)}}`)).toHaveProperty('id', id(96001))
  })

  it('distinguishes a finite, unbounded, absent and empty range', async () => {
    expect(await repository().findById(id(96001))).toHaveProperty(
      'lastRecordDate',
      new Date('2026-01-03T10:00:00Z'),
    )
    expect(await repository().findById(id(96002))).toHaveProperty('lastRecordDate', null)
    expect(await repository().findById(id(96003))).not.toHaveProperty('lastRecordDate')
    expect(await repository().findById(id(96004))).not.toHaveProperty('lastRecordDate')
  })

  it('does not execute injected COG text and returns absence for unknown identifiers', async () => {
    expect(await repository().findByCog("96001' OR true --")).toEqual([])
    expect(await repository().findById(id(96999))).toBeUndefined()
    expect(await repository().findByCog('96001')).toHaveLength(4)
  })
  it('counts active children, including for an inactive parent, and distinguishes an empty/unknown district', async () => {
    expect(await repository().findCounts(id(96001))).toEqual({
      districtID: id(96001),
      commonToponymCount: 1,
      addressCount: 2,
    })
    expect(await repository().findCounts(id(96004))).toEqual({
      districtID: id(96004),
      commonToponymCount: 0,
      addressCount: 1,
    })
    expect(await repository().findCounts(id(96003))).toEqual({
      districtID: id(96003),
      commonToponymCount: 0,
      addressCount: 0,
    })
    expect(await repository().findCounts(id(96999))).toBeUndefined()
  })
  it('preserves the request UUID spelling in the count envelope for all PostgreSQL UUID forms', async () => {
    for (const requested of [id(96001).replaceAll('-', ''), `{${id(96001)}}`]) {
      expect(await repository().findCounts(requested)).toEqual({
        districtID: requested,
        commonToponymCount: 1,
        addressCount: 2,
      })
    }
    const uppercase = 'AAAAAAAA-0000-4000-8000-000000096010'
    expect(await repository().findCounts(uppercase)).toEqual({
      districtID: uppercase,
      commonToponymCount: 0,
      addressCount: 0,
    })
  })
})
