/** Transverse integration: owned PostGIS + RabbitMQ, actual postal worker, merger and writer mapping.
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
import type { EnrichedBal } from '../../merger/src/merge.js'
import { createEnrichmentMerger } from '../../merger/src/merge.js'
import type { PostalEnrichment, PostalMessage } from '../src/enrichment.js'
import { createPostalRabbitConfig } from '../src/rabbitmq.config.js'
import { startPostalWorker } from '../src/worker.js'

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
const failed: { reason?: string; original?: { id?: string } }[] = []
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
      })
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
      }, 25000)
      const config = createPostalRabbitConfig(
        {
          protocol: 'amqp',
          hostname: '127.0.0.1',
          port: rabbitPort,
          user: 'postal_test',
          password: 'postal-test-only',
        },
        '/',
        undefined,
        50,
      )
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
        testInput: {
          exchange: 'ban.pipeline',
          routingKey: 'bal.enrich',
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
        },
        loadPool: async () =>
          new Pool({ connectionString: url, connectionTimeoutMillis: 1000, query_timeout: 3000 }),
        report: () => {},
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
    { timeout: 30000 },
  )

  const send = async (input: unknown) => {
    if (!broker) throw new Error('No owned broker')
    return publishConfirmed(broker, 'testInput', input)
  }
  const output = async (id: string, count = 1) => {
    await waitFor(() => received.filter((item) => item.id === id).length >= count)
    return received.filter((item) => item.id === id)[count - 1]
  }

  it('passes codes and labels through actual consumption, joining and writer mapping, including replay', async () => {
    const input = message('postal-nominal')
    await send(input)
    const enriched = await output(input.id)
    assert.deepEqual(enriched.meta, input.meta)
    const outputs: EnrichedBal[] = []
    const merger = createEnrichmentMerger(async (value) => {
      outputs.push(value)
    })
    await merger.accept(enriched, 'postal-code')
    for (const service of ['beautifier', 'target-key', 'old-district'])
      await merger.accept(input, service)
    assert.equal(outputs.length, 1)
    const prepared = getBanObjectsFromBalRows(outputs[0].rows, 'fra')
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
    await send(input)
    await waitFor(() => failed.some((item) => item.original?.id === input.id))
    assert.equal(
      received.some((item) => item.id === input.id),
      false,
    )
    const failure = failed.find((item) => item.original?.id === input.id)
    assert.ok(failure)
    assert.equal(failure.reason, 'retry-exhausted')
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
})
