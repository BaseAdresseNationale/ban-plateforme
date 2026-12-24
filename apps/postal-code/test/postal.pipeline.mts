/** Transverse integration: owned PostGIS + RabbitMQ, actual postal worker and writer mapping.
 * No existing database, broker, environment file or external reference is used.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { Pool } from 'pg'
import rascal from 'rascal'

import { publishConfirmed } from '@ban/rabbitmq/pipeline'

import { getBanObjectsFromBalRows } from '../../ban-core-writer/src/helper.js'
import type { PostalEnrichment, PostalMessage } from '../src/enrichment.js'
import { createPostalRabbitConfig, publications } from '../src/rabbitmq.config.js'
import { createPostalRepository } from '../src/repository.js'
import { startPostalWorker, withPostalSnapshot } from '../src/worker.js'

const enabled = process.env.RUN_POSTAL_PIPELINE_TESTS === '1'
const suffix = randomBytes(6).toString('hex')
const label = `postal-pipeline-${suffix}`
const database = `ban_postal_pipeline_${suffix}`
const resources = [
  {
    name: `ban-postal-pipeline-test-${suffix}-pg`,
    image: 'postgis/postgis:17-3.4',
    port: '5432',
    storage: '/var/lib/postgresql/data',
    id: '',
  },
  {
    name: `ban-postal-pipeline-test-${suffix}-rabbit`,
    image: 'rabbitmq:3.13-management',
    port: '5672',
    storage: '/var/lib/rabbitmq',
    id: '',
  },
]
const run = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
function identity(resource: (typeof resources)[number]) {
  assert.match(resource.id, /^[a-f0-9]{64}$/)
  const [state] = JSON.parse(run('inspect', resource.id))
  assert.equal(state.Id, resource.id)
  assert.equal(state.Name, `/${resource.name}`)
  assert.equal(state.Config.Image, resource.image)
  assert.equal(state.Config.Labels['ban.postal.pipeline-test'], label)
  assert.ok(Object.hasOwn(state.HostConfig.Tmpfs, resource.storage))
  assert.ok(state.Mounts.every((mount: { Type: string }) => mount.Type !== 'volume'))
  const ports = state.NetworkSettings.Ports[`${resource.port}/tcp`]
  assert.equal(ports.length, 1)
  assert.equal(ports[0].HostIp, '127.0.0.1')
  return Number(ports[0].HostPort)
}
const waitFor = async (test: () => boolean | Promise<boolean>, duration = 15000) => {
  const deadline = Date.now() + duration
  while (Date.now() < deadline) {
    try {
      if (await test()) return
    } catch {
      /* Wait only on these freshly created services. */
    }
    await delay(50)
  }
  throw new Error('Owned postal pipeline fixture did not become ready')
}
let pool: Pool | undefined
let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
let stopWorker: (() => Promise<void>) | undefined
const received: PostalMessage[] = []
const failed: { reason?: string; originalBase64?: string; original?: { id?: string } }[] = []
const workerEvents: string[] = []
const rabbitConnection = (port: number) => ({
  protocol: 'amqp',
  hostname: '127.0.0.1',
  port,
  user: 'postal_test',
  password: 'postal-test-only',
})
const message = (id: string, commune = '96001') => ({
  id,
  meta: { filename: 'postal-fictive.csv', parsedAt: '2026-01-01T00:00:00Z' },
  rows: [
    {
      __balRowIndex: 0,
      commune_insee: commune,
      commune_nom: 'Commune fictive',
      id_ban_commune: '00000000-0000-4000-8000-000000096001',
      id_ban_toponyme: '00000000-0000-4000-8000-000000096002',
      id_ban_adresse: '00000000-0000-4000-8000-000000096003',
      numero: '12',
      voie_nom: 'Voie fictive',
      long: '2',
      lat: '46',
    },
  ],
})

// The opt-in suite remains skipped when imported or run without its explicit activation.
describe('postal worker on disposable PostGIS and RabbitMQ', { skip: !enabled }, () => {
  before(
    async () => {
      assert.match(
        JSON.parse(run('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')),
        /^unix:\/\//,
      )
      if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:\/\//)
      for (const resource of resources) run('image', 'inspect', resource.image)
      for (const resource of resources) {
        resource.id = run(
          'run',
          '--detach',
          '--pull=never',
          '--name',
          resource.name,
          '--label',
          `ban.postal.pipeline-test=${label}`,
          '--publish',
          `127.0.0.1::${resource.port}`,
          '--tmpfs',
          resource.storage,
          ...(resource.port === '5432'
            ? [
                '--env',
                `POSTGRES_DB=${database}`,
                '--env',
                'POSTGRES_USER=postal_test',
                '--env',
                'POSTGRES_PASSWORD=postal-test-only',
              ]
            : [
                '--env',
                'RABBITMQ_DEFAULT_USER=postal_test',
                '--env',
                'RABBITMQ_DEFAULT_PASS=postal-test-only',
                // Accélération du réessai interne du seul broker jetable après un retour non routable.
                '--env',
                'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=-rabbit dead_letter_worker_publisher_confirm_timeout 1000',
              ]),
          resource.image,
        )
        console.info(`[postal-pipeline] created ${resource.name} ${resource.id}`)
      }
      const pgPort = identity(resources[0])
      const rabbitPort = identity(resources[1])
      const url = `postgresql://postal_test:postal-test-only@127.0.0.1:${pgPort}/${database}`
      pool = new Pool({ connectionString: url, connectionTimeoutMillis: 1000, query_timeout: 3000 })
      await waitFor(async () => {
        if (!pool) throw new Error('No owned pool')
        await pool.query('SELECT 1')
        return true
      }, 45_000)
      const verified = await pool.query('SELECT current_database() AS db, current_user AS role')
      assert.deepEqual(verified.rows[0], { db: database, role: 'postal_test' })
      await pool.query(
        readFileSync(
          new URL(
            '../../../packages/prisma-client/prisma/migrations/0012_postal_reference/migration.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
      await pool.query(`INSERT INTO postal.datanova ("inseeCom", "postalCodes", "libelleAcheminementWithPostalCodes") VALUES
      ('96001', ARRAY['96001'], '{"96001":"COMMUNE FICTIVE"}'),
      ('96003', ARRAY['96003','96004'], '{"96003":"SECTEUR FICTIF A","96004":"SECTEUR FICTIF B"}'),
      ('96004', ARRAY['96005'], '{"96005":null}')`)
      await pool.query(`WITH p AS (SELECT ST_Transform(ST_SetSRID(ST_MakePoint(2,46),4326),2154) AS g)
      INSERT INTO postal.postal_area ("inseeCom", "postalCode", geometry)
      SELECT '96001','96001',ST_Buffer(g,100) FROM p
      UNION ALL SELECT '96003','96003',ST_Buffer(g,100) FROM p
      UNION ALL SELECT '96003','96004',ST_Buffer(g,100) FROM p
      UNION ALL SELECT '96004','96005',ST_Buffer(g,100) FROM p`)
      await waitFor(async () => {
        run('exec', resources[1].id, 'rabbitmq-diagnostics', '-q', 'check_running')
        run('exec', resources[1].id, 'rabbitmq-diagnostics', '-q', 'check_port_connectivity')
        return true
      }, 45_000)
      const config = createPostalRabbitConfig(rabbitConnection(rabbitPort), '/', undefined, 50)
      const vhost = config.vhosts['/']
      Object.assign(vhost.queues, { results: { assert: true, options: { durable: true } } })
      Object.assign(vhost.bindings, {
        testOutput: {
          source: 'ban.pipeline',
          destination: 'results',
          bindingKey: 'bal.enriched.postal-code',
        },
      })
      Object.assign(vhost.subscriptions, { results: { queue: 'results', prefetch: 1 } })
      Object.assign(vhost.subscriptions, {
        failures: { queue: 'ban.postal-code.dead-letter', prefetch: 1 },
      })
      Object.assign(vhost.publications, {
        malformed: {
          exchange: 'ban.pipeline',
          routingKey: 'bal.enriched.ban-district-admin',
          confirm: true,
          options: { persistent: true, mandatory: true, contentType: 'application/json' },
        },
        testInput: {
          exchange: 'ban.pipeline',
          routingKey: 'bal.enriched.ban-district-admin',
          confirm: true,
          options: { persistent: true, mandatory: true },
        },
      })
      try {
        broker = await rascal.BrokerAsPromised.create(config)
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'broker' in error &&
          typeof error.broker === 'symbol'
        ) {
          const partial = (error as Record<symbol, { shutdown(): Promise<void> }>)[error.broker]
          await partial?.shutdown()
        }
        throw error
      }
      broker.on('error', () => {})
      for (const [subscription, target] of [
        ['results', received],
        ['failures', failed],
      ] as const) {
        const consumer = await broker.subscribe(subscription)
        consumer.on('error', () => {})
        consumer.on('message', (_message, content, ack) => {
          target.push(content)
          ack()
        })
      }
      stopWorker = await startPostalWorker({
        env: {
          PG_URL: url,
          RABBITMQ_HOST: '127.0.0.1',
          RABBITMQ_PORT: String(rabbitPort),
          RABBITMQ_USER: 'postal_test',
          RABBITMQ_PASSWORD: 'postal-test-only',
          POSTAL_CODE_RETRY_DELAY_MS: '50',
          POSTAL_CODE_TOLERANCE_METERS: '5',
        },
        loadPool: async () =>
          new Pool({
            connectionString: url,
            application_name: label,
            connectionTimeoutMillis: 1000,
            query_timeout: 3000,
          }),
        report: (event) => workerEvents.push(event),
      })
    },
    { timeout: 60000 },
  )

  after(
    async () => {
      try {
        await stopWorker?.()
      } finally {
        try {
          await broker?.shutdown()
        } finally {
          try {
            await pool?.end()
          } finally {
            for (const resource of resources.slice().reverse()) {
              if (!resource.id) continue
              identity(resource)
              run('rm', '--force', resource.id)
              console.info(`[postal-pipeline] removed ${resource.name} ${resource.id}`)
            }
          }
        }
      }
    },
    { timeout: 110_000 },
  )

  const send = async (input: unknown) => {
    if (!broker) throw new Error('No owned broker')
    return publishConfirmed(broker, 'testInput', input)
  }
  const output = async (id: string, count = 1) => {
    await waitFor(() => received.filter((item) => item.id === id).length >= count)
    return received.filter((item) => item.id === id)[count - 1]
  }

  it('passes codes and labels through actual consumption and writer mapping, including replay', async () => {
    const input = message('postal-nominal')
    await send(input)
    const enriched = await output(input.id)
    assert.deepEqual(enriched.meta, input.meta)
    const prepared = getBanObjectsFromBalRows(enriched.rows, 'fra')
    for (const object of [
      prepared.addresses[input.rows[0].id_ban_adresse],
      prepared.commonToponyms[input.rows[0].id_ban_toponyme],
    ]) {
      assert.deepEqual(object.meta.laPoste, {
        codePostal: ['96001'],
        libelleAcheminement: 'COMMUNE FICTIVE',
        libellesAcheminement: { '96001': 'COMMUNE FICTIVE' },
        statuses: ['matched'],
      })
    }
    await send(input)
    assert.deepEqual(await output(input.id, 2), enriched)
  })

  it('applies the configured five-metre fallback without the HTTP server', async () => {
    assert.ok(pool)
    // The test area extends 100 projected metres north of the centre.
    for (const [distance, expected] of [
      [103, 'matched'],
      [107, 'not-found'],
    ] as const) {
      const {
        rows: [position],
      } = await pool.query(
        `SELECT ST_X(p)::text AS long, ST_Y(p)::text AS lat
        FROM (SELECT ST_Project(ST_SetSRID(ST_Point(2,46),4326)::geography, $1::float8, 0)::geometry AS p) s`,
        [distance],
      )
      const input = message(`postal-distance-${distance}`)
      Object.assign(input.rows[0], position)
      await send(input)
      const postal = (await output(input.id)).rows[0].ban_enrich_postal as PostalEnrichment
      assert.equal(postal.status, expected)
      assert.deepEqual(postal.codes, expected === 'matched' ? ['96001'] : [])
    }
  })

  it('survives loss of its own idle PostgreSQL client and reads again', async () => {
    assert.ok(pool)
    identity(resources[0])
    const first = message('postal-before-idle-loss')
    await send(first)
    await output(first.id)
    const start = workerEvents.length
    const killed = await pool.query(
      `SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
       WHERE datname=current_database() AND datname=$1 AND usename=current_user
       AND application_name=$2 AND state='idle' AND pid<>pg_backend_pid()`,
      [database, label],
    )
    assert.deepEqual(killed.rows, [{ terminated: true }])
    await waitFor(() => workerEvents.includes('idle-connection-lost', start))
    const next = message('postal-after-idle-loss')
    await send(next)
    const enriched = await output(next.id)
    assert.equal((enriched.rows[0].ban_enrich_postal as PostalEnrichment).status, 'matched')
  })

  for (const fault of ['disconnect', 'timeout']) {
    it(`retries a blocked read after a PostgreSQL ${fault} and obtains a fresh client`, async () => {
      assert.ok(pool)
      identity(resources[0])
      const db = pool
      const input = message(`postal-blocked-${fault}`)
      const start = workerEvents.length
      const blocker = await db.connect()
      const worker = `FROM pg_stat_activity WHERE datname=current_database() AND datname=$1
        AND usename=current_user AND application_name=$2 AND pid<>pg_backend_pid()`
      let blockedPid: number | undefined
      try {
        await blocker.query('BEGIN')
        await blocker.query('LOCK TABLE postal.datanova IN ACCESS EXCLUSIVE MODE')
        await send(input)
        await waitFor(async () => {
          const { rows } = await db.query(`SELECT pid ${worker} AND wait_event_type='Lock'`, [
            database,
            label,
          ])
          blockedPid = rows[0]?.pid
          return blockedPid !== undefined
        })
        if (fault === 'disconnect') {
          identity(resources[0])
          const killed = await db.query(
            `SELECT pg_terminate_backend(pid) AS terminated ${worker} AND pid=$3 AND wait_event_type='Lock'`,
            [database, label, blockedPid],
          )
          assert.deepEqual(killed.rows, [{ terminated: true }])
        }
        await waitFor(() => workerEvents.includes('retry-confirmed', start))
        assert.ok(!received.some((item) => item.id === input.id))
      } finally {
        blocker.release(true)
      }
      const enriched = await output(input.id)
      assert.equal((enriched.rows[0].ban_enrich_postal as PostalEnrichment).status, 'matched')
      const { rows } = await db.query(`SELECT pid ${worker}`, [database, label])
      assert.equal(rows.length, 1)
      assert.notEqual(rows[0].pid, blockedPid)
    })
  }

  it('keeps a single postal snapshot across a concurrent committed change', async () => {
    assert.ok(pool)
    identity(resources[0])
    const db = pool
    const commune = { inseeCom: '96009' }
    await db.query(`INSERT INTO postal.datanova ("inseeCom", "postalCodes", "libelleAcheminementWithPostalCodes")
      VALUES ('96009', ARRAY['96009'], '{"96009":"AVANT"}')`)
    await withPostalSnapshot(db, async (client) => {
      const read = createPostalRepository(client)
      const before = await read(commune)
      assert.equal(before.matches[0].label, 'AVANT')
      await db.query(`UPDATE postal.datanova SET "libelleAcheminementWithPostalCodes" =
        '{"96009":"APRES"}' WHERE "inseeCom"='96009'`)
      assert.deepEqual(await read(commune), before)
    })
    const after = await createPostalRepository(db)(commune)
    assert.equal(after.matches[0].label, 'APRES')
  })

  it('quarantines the exact bytes of malformed JSON before processing the next delivery', async () => {
    assert.ok(broker)
    const bytes = Buffer.from([123, 34, 255])
    await publishConfirmed(broker, 'malformed', bytes)
    await waitFor(() => failed.some((item) => item.reason === 'invalid-content'))
    const rejected = failed.filter((item) => item.reason === 'invalid-content')
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].originalBase64, bytes.toString('base64'))
    const valid = message('after-invalid-json', '96001')
    await send(valid)
    await output(valid.id)
  })

  it('keeps missing and ambiguous results distinct through real references', async () => {
    for (const [commune, status] of [
      ['96099', 'not-found'],
      ['96003', 'ambiguous'],
    ]) {
      const input = message(`postal-${status}`, commune)
      await send(input)
      const enriched = await output(input.id)
      assert.deepEqual(enriched.rows[0].ban_enrich_postal, { status, codes: [], labels: {} })
    }
  })

  it('retries incomplete references to quarantine, then allows a corrected explicit replay', async () => {
    const input = message('postal-technical-failure', '96004')
    const start = workerEvents.length
    await send(input)
    await waitFor(() => failed.some((item) => item.original?.id === input.id))
    assert.equal(
      received.some((item) => item.id === input.id),
      false,
    )
    const failure = failed.find((item) => item.original?.id === input.id)
    assert.ok(failure)
    assert.equal(failure.reason, 'retry-exhausted')
    await waitFor(() => workerEvents.includes('quarantine-confirmed', start))
    assert.deepEqual(workerEvents.slice(start), [
      'retry-confirmed',
      'retry-confirmed',
      'retry-confirmed',
      'quarantine-confirmed',
    ])
    assert.ok(pool)
    await pool.query(`UPDATE postal.datanova SET "libelleAcheminementWithPostalCodes" =
      '{"96005":"LIBELLE FICTIF REPARE"}' WHERE "inseeCom"='96004'`)
    await send(input)
    const enriched = await output(input.id)
    assert.equal((enriched.rows[0].ban_enrich_postal as PostalEnrichment).status, 'matched')
    assert.equal(
      (enriched.rows[0].ban_enrich_postal as PostalEnrichment).labels['96005'],
      'LIBELLE FICTIF REPARE',
    )
  })

  it('retains the expired retry while its private destination is absent', async () => {
    const rabbit = resources[1]
    const connection = rabbitConnection(identity(rabbit))
    const destination = 'postal.deferred'
    const scope = createPostalRabbitConfig(connection, '/', destination, 50).vhosts['/']
    const retry = scope.publications[publications.retry]
    const sender = await rascal.BrokerAsPromised.create({
      vhosts: {
        '/': {
          connection,
          queues: { [retry.queue]: scope.queues[retry.queue] },
          publications: { deferred: retry },
        },
      },
    })
    const input = message('postal-delayed-return')
    try {
      await publishConfirmed(sender, 'deferred', input, { 'postal-code-attempts': 2 })
      let queues: { name: string; type: string; messages_ready: number }[] = []
      await waitFor(() => {
        identity(rabbit)
        queues = JSON.parse(
          run(
            'exec',
            rabbit.id,
            'rabbitmqctl',
            '-q',
            'list_queues',
            '--formatter=json',
            'name',
            'type',
            'messages_ready',
          ),
        )
        return queues.some((queue) => queue.name === retry.queue && queue.messages_ready === 0)
      })
      assert.equal(
        queues.some((queue) => queue.name === destination),
        false,
      )
      const source = queues.find((queue) => queue.name === retry.queue)
      assert.equal(source?.type, 'quorum')
      assert.equal(source?.messages_ready, 0)
    } finally {
      await sender.shutdown()
    }
    const receiver = await rascal.BrokerAsPromised.create({
      vhosts: {
        '/': {
          connection,
          queues: { [destination]: scope.queues[destination] },
          subscriptions: { returned: { queue: destination, prefetch: 1 } },
        },
      },
    })
    try {
      const session = await receiver.subscribe('returned')
      const deliveries: { content: unknown; attempts: unknown; reason: unknown }[] = []
      session.on('message', (raw, content, ack) => {
        const headers = raw.properties.headers
        deliveries.push({
          content,
          attempts: headers?.['postal-code-attempts'],
          reason: headers?.['x-death']?.[0]?.reason,
        })
        ack()
      })
      await waitFor(() => deliveries.length > 0, 25_000)
      assert.deepEqual(deliveries[0], { content: input, attempts: 2, reason: 'expired' })
    } finally {
      await receiver.shutdown()
    }
  })
})
