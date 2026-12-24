/** Contrat transversal : contexte SQL -> RabbitMQ -> projection Mongo et BAL enrichie.
 * Opt-in, images déjà locales, conteneurs possédés à stockage éphémère uniquement.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { Pool } from 'pg'
import rascal from 'rascal'

import { createAdministrativeProjectionConsumer } from '../../apps/ban-core-writer/src/administrative-context.js'
import { getBanObjectsFromBalRows } from '../../apps/ban-core-writer/src/helper.js'
import {
  rabbitmqConfig as writerConfig,
  subscriptions as writerSubscriptions,
} from '../../apps/ban-core-writer/src/rabbitmq.config.js'
import { createAdministrativeConsumer } from '../../apps/ban-district-admin/src/consumer.js'
import { contentHash } from '../../apps/ban-district-admin/src/context.js'
import { createContextOutbox } from '../../apps/ban-district-admin/src/outbox.js'
import {
  createAdministrativeRabbitConfig,
  publications,
  subscriptions,
} from '../../apps/ban-district-admin/src/rabbitmq.config.js'
import { createDistrictRepository } from '../../apps/ban-district-admin/src/repository.js'
import {
  administrativeBal,
  administrativeUpdate,
  districtId,
} from '../../apps/ban-district-admin/src/test-support.js'
import { publishConfirmed } from '../../packages/rabbitmq/src/pipeline.js'

const enabled = process.env.RUN_ADMIN_CONTEXT_PIPELINE_TESTS === '1'
const root = fileURLToPath(new URL('../../', import.meta.url))
// Réutilisation de la dépendance Mongo du writer ; aucune nouvelle dépendance du service admin.
const { MongoClient } = createRequire(
  new URL('../../apps/ban-core-writer/package.json', import.meta.url),
)('mongodb')
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

test('livraison administrative réelle sur ressources jetables', {
  skip: !enabled,
  timeout: 180_000,
}, async (t) => {
  const suffix = randomBytes(6).toString('hex')
  const label = `admin-pipeline-${suffix}`
  const database = `ban_admin_pipeline_${suffix}`
  const containers: { id: string; name: string; image: string; internalPort: string }[] = []
  const brokers: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>>[] = []
  let pool: Pool | undefined
  let mongo: InstanceType<typeof MongoClient> | undefined
  const identity = (container: (typeof containers)[number]) => {
    const [state] = JSON.parse(docker('inspect', container.id))
    assert.equal(state.Id, container.id)
    assert.equal(state.Name, `/${container.name}`)
    assert.equal(state.Config.Labels['ban.admin-pipeline.test'], label)
    assert.equal(state.Config.Image, container.image)
    assert(state.HostConfig.Tmpfs)
    assert(state.Mounts.every((mount: { Type: string }) => mount.Type !== 'volume'))
    return state
  }
  t.after(async () => {
    for (const broker of brokers.reverse()) await broker.shutdown().catch(() => {})
    await mongo?.close().catch(() => {})
    await pool?.end().catch(() => {})
    for (const container of containers.reverse()) {
      identity(container)
      docker('rm', '--force', container.id)
      console.info(`[admin-pipeline] removed ${container.name}; id:${container.id}`)
    }
  })
  const endpoint = JSON.parse(
    docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'),
  )
  assert.match(endpoint, /^unix:\/\//)
  if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:\/\//)
  assert.equal(existsSync(`${root}/.env`), false)
  assert.equal(existsSync(`${root}/packages/prisma-client/.env`), false)
  const start = (
    kind: string,
    image: string,
    internalPort: string,
    storage: string[],
    env: string[],
  ) => {
    docker('image', 'inspect', image)
    const name = `ban-admin-pipeline-${suffix}-${kind}`
    const id = docker(
      'run',
      '--detach',
      '--pull=never',
      '--name',
      name,
      '--label',
      `ban.admin-pipeline.test=${label}`,
      '--publish',
      `127.0.0.1::${internalPort}`,
      ...storage.flatMap((value) => ['--tmpfs', value]),
      ...env.flatMap((value) => ['--env', value]),
      image,
    )
    const container = { id, name, image, internalPort: `${internalPort}/tcp` }
    containers.push(container)
    const state = identity(container)
    const ports = state.NetworkSettings.Ports[container.internalPort]
    assert.equal(ports.length, 1)
    assert.equal(ports[0].HostIp, '127.0.0.1')
    console.info(`[admin-pipeline] created ${name}; id:${id}; loopback:${ports[0].HostPort}`)
    return Number(ports[0].HostPort)
  }
  const pgPort = start(
    'pg',
    'postgis/postgis:17-3.4',
    '5432',
    ['/var/lib/postgresql/data'],
    [
      `POSTGRES_DB=${database}`,
      'POSTGRES_USER=admin_pipeline_owner',
      'POSTGRES_PASSWORD=synthetic-only',
    ],
  )
  const mongoPort = start('mongo', 'mongo:6', '27017', ['/data/db', '/data/configdb'], [])
  const rabbitPort = start(
    'rabbit',
    'rabbitmq:3.13-management',
    '5672',
    ['/var/lib/rabbitmq'],
    ['RABBITMQ_DEFAULT_USER=synthetic', 'RABBITMQ_DEFAULT_PASS=synthetic-only'],
  )
  const testPool = new Pool({
    host: '127.0.0.1',
    port: pgPort,
    database,
    user: 'admin_pipeline_owner',
    password: 'synthetic-only',
    connectionTimeoutMillis: 1000,
  })
  pool = testPool
  const waitUntil = async (name: string, probe: () => Promise<boolean>, timeout = 30_000) => {
    const readyBy = Date.now() + timeout
    while (Date.now() < readyBy) {
      try {
        if (await probe()) return
      } catch {
        /* Attente des seules ressources possédées. */
      }
      await delay(100)
    }
    throw new Error(`Administrative pipeline deadline: ${name}`)
  }
  await waitUntil('PostgreSQL', async () => Boolean(await testPool.query('SELECT 1')), 60_000)
  assert.deepEqual(
    (await pool.query('SELECT current_database() AS db,current_user AS role')).rows,
    [{ db: database, role: 'admin_pipeline_owner' }],
  )
  const migration = spawnSync(
    'pnpm',
    ['exec', 'prisma', 'migrate', 'deploy', '--config', 'packages/prisma-client/prisma.config.ts'],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        PGSSLMODE: 'disable',
        PG_URL: `postgresql://admin_pipeline_owner:synthetic-only@127.0.0.1:${pgPort}/${database}?schema=ban`,
        PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:1',
      },
    },
  )
  assert.equal(migration.status, 0, migration.stdout + migration.stderr)
  await pool.query(
    `INSERT INTO ban.district
    (id,labels,"updateDate",config,meta,range_validity,"isActive") VALUES
    ($1, ARRAY['{"isoCode":"fra","value":"COMMUNE FICTIVE"}'::jsonb], '2026-01-01', '{}',
    '{"insee":{"cog":"96001"}}', tstzrange('2026-01-01',NULL),true)`,
    [districtId],
  )
  const repository = createDistrictRepository(pool)
  await repository.save(districtId, '96001', administrativeUpdate, true)
  const outbox = createContextOutbox(pool)
  const testMongo = new MongoClient(`mongodb://127.0.0.1:${mongoPort}`, {
    serverSelectionTimeoutMS: 1000,
  })
  mongo = testMongo
  await waitUntil(
    'MongoDB',
    async () => {
      await testMongo.connect()
      return true
    },
    60_000,
  )
  const collection = mongo.db(database).collection('administrativeContexts')
  await waitUntil(
    'RabbitMQ',
    async () => {
      try {
        docker('exec', containers[2].id, 'rabbitmq-diagnostics', '-q', 'check_running')
        docker('exec', containers[2].id, 'rabbitmq-diagnostics', '-q', 'check_port_connectivity')
        return true
      } catch {
        return false
      }
    },
    60_000,
  )
  const connection = {
    protocol: 'amqp',
    hostname: '127.0.0.1',
    port: rabbitPort,
    user: 'synthetic',
    password: 'synthetic-only',
  }
  const adminConfig = createAdministrativeRabbitConfig(connection, '/', 'synthetic-admin', 50)
  const admin = await rascal.BrokerAsPromised.create(adminConfig)
  brokers.push(admin)
  admin.on('error', () => {})
  // Aucun consommateur n'est encore raccordé : le message mandatory revient, l'outbox reste.
  await assert.rejects(() =>
    outbox.deliverOne((update) => publishConfirmed(admin, publications.updated, update)),
  )
  assert.equal((await pool.query('SELECT 1 FROM district_admin.outbox')).rowCount, 1)
  const config = structuredClone(writerConfig)
  config.vhosts['/'].connection = connection
  config.vhosts['/'].queues['ban.writer-administrative-context.retry'].options.messageTtl = 50
  const writer = await rascal.BrokerAsPromised.create(config)
  brokers.push(writer)
  writer.on('error', () => {})
  let callbackCount = 0
  let latestRevision = 0
  const consumer = createAdministrativeProjectionConsumer(
    {
      updateOne: (filter, update, options) => collection.updateOne(filter, update, options),
      findOne: (filter) => collection.findOne(filter),
    },
    writer,
    async (current) => {
      callbackCount++
      if (callbackCount === 1) throw new Error('Synthetic interrupted publication')
      latestRevision = current.revision
    },
  )
  const subscription = await writer.subscribe(writerSubscriptions.administrativeContextUpdated)
  subscription.on('error', () => {})
  subscription.on('message', (message, content, ack) => {
    void consumer(content, message.properties.headers?.['administrative-projection-attempts'], ack)
  })
  await outbox.deliverOne((update) => publishConfirmed(admin, publications.updated, update))
  await waitUntil('projection retry', async () => callbackCount >= 2)
  assert.equal(latestRevision, 1)
  assert.equal((await collection.findOne({ _id: districtId }))?.context.population, 0)
  for (const population of [12, 42]) {
    const context = { ...administrativeUpdate.context, population }
    await repository.save(
      districtId,
      '96001',
      {
        ...administrativeUpdate,
        context,
        contentHash: contentHash(administrativeUpdate.reference, context),
      },
      true,
    )
  }
  await outbox.deliverOne((update) => publishConfirmed(admin, publications.updated, update))
  await waitUntil('latest revision', async () => latestRevision === 3)
  assert.equal((await collection.findOne({ _id: districtId }))?.context.population, 42)
  // Perte simulée de la seule projection fictive après une livraison confirmée.
  for (const container of containers) identity(container)
  assert.equal((await collection.deleteOne({ _id: districtId, revision: 3 })).deletedCount, 1)
  assert.equal((await pool.query('SELECT 1 FROM district_admin.outbox')).rowCount, 0)
  const requeue = readFileSync(
    new URL('../../apps/ban-district-admin/sql/requeue-contexts.sql', import.meta.url),
    'utf8',
  )
  assert.equal((await pool.query(requeue)).rowCount, 1)
  assert.equal((await pool.query(requeue)).rowCount, 0)
  const beforeRecovery = callbackCount
  await outbox.deliverOne((update) => publishConfirmed(admin, publications.updated, update))
  await waitUntil('projection recovery', async () => callbackCount > beforeRecovery)
  assert.equal(latestRevision, 3)
  assert.equal((await collection.findOne({ _id: districtId }))?.context.population, 42)

  const callsBeforeReplay = callbackCount
  await publishConfirmed(admin, publications.updated, administrativeUpdate)
  await waitUntil('projection replay', async () => callbackCount > callsBeforeReplay)
  assert.equal(latestRevision, 3)
  assert.equal((await collection.findOne({ _id: districtId }))?.revision, 3)

  // Réponse BAL réelle : le stockage dédié est la seule source administrative du worker.
  const destinations = [
    'ban.beautifier',
    'ban.target-key',
    'ban.old-district',
    'ban.postal-code',
    'ban.merger',
  ]
  const enrichedQueue = 'synthetic-administrative-merger'
  const merger = await rascal.BrokerAsPromised.create({
    vhosts: {
      '/': {
        connection,
        exchanges: { 'ban.pipeline': { type: 'topic', assert: true, options: { durable: true } } },
        queues: Object.fromEntries(
          [...destinations, enrichedQueue].map((queue) => [
            queue,
            { assert: true, options: { durable: true } },
          ]),
        ),
        bindings: {
          enriched: {
            source: 'ban.pipeline',
            destination: enrichedQueue,
            bindingKey: 'bal.enriched.ban-district-admin',
          },
        },
        subscriptions: {
          enriched: { queue: enrichedQueue, prefetch: 1 },
          ...Object.fromEntries(destinations.map((queue) => [queue, { queue, prefetch: 1 }])),
        },
        publications: {
          input: {
            exchange: 'ban.pipeline',
            routingKey: 'bal.parsed',
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
        },
      },
    },
  })
  brokers.push(merger)
  merger.on('error', () => {})
  let enriched: { rows: Record<string, unknown>[] } | undefined
  const deliveries = new Map<string, unknown[]>()
  for (const queue of destinations) {
    const messages: unknown[] = []
    deliveries.set(queue, messages)
    const subscription = await merger.subscribe(queue)
    subscription.on('error', () => {})
    subscription.on('message', (message, content, ack) => {
      assert.equal(message.fields.routingKey, 'bal.enriched.ban-district-admin')
      assert.equal(message.properties.deliveryMode, 2)
      messages.push(content)
      ack()
    })
  }
  const output = await merger.subscribe('enriched')
  output.on('error', () => {})
  output.on('message', (_message, content, ack) => {
    enriched = content
    ack()
  })
  const input = await admin.subscribe(subscriptions.enrich)
  input.on('error', () => {})
  const attempts: unknown[] = []
  const enrich = createAdministrativeConsumer(
    {
      async read(id) {
        if (attempts.length === 1) throw new Error('Synthetic interrupted read')
        return repository.read(id)
      },
    },
    admin,
  )
  input.on('message', (message, content, ack) => {
    const attempt = message.properties.headers?.['administrative-attempts']
    attempts.push(attempt)
    void enrich(content, attempt, ack)
  })
  await publishConfirmed(merger, 'input', {
    ...administrativeBal,
    rows: administrativeBal.rows.map((row) => ({
      ...row,
      commune_insee: '96003',
      id_ban_toponyme: '11111111-1111-4111-8111-111111111104',
      voie_nom: 'VOIE FICTIVE',
      commune_nom: 'COMMUNE FICTIVE',
      numero: '1',
    })),
  })
  await waitUntil('enrichment', async () => Boolean(enriched))
  assert.ok(enriched)
  assert.deepEqual(attempts, [undefined, 1])
  await waitUntil('four downstream services and merger', async () =>
    [...deliveries.values()].every((messages) => messages.length === 1),
  )
  for (const messages of deliveries.values()) assert.deepEqual(messages, [enriched])
  assert.ok(enriched.rows.every((row) => row.commune_insee === '96001'))
  const documents = getBanObjectsFromBalRows(enriched.rows, 'fra')
  assert.equal(documents.districts[districtId].administrativeContext.context.population, 42)
  assert.equal(documents.districts[districtId].administrativeContext.revision, 3)

  const fallbackRow = {
    ...administrativeBal.rows[0],
    id_ban_commune: '',
    commune_nom: 'COMMUNE FICTIVE',
    voie_nom: 'VOIE FICTIVE',
    numero: '1',
  }
  enriched = undefined
  await publishConfirmed(merger, 'input', {
    id: 'synthetic-administrative-fallback',
    rows: [{ ...fallbackRow, ban_enrich_administrative_context: administrativeUpdate }],
  })
  await waitUntil('administrative fallback', async () => Boolean(enriched))
  assert.deepEqual(enriched, {
    id: 'synthetic-administrative-fallback',
    rows: [fallbackRow],
  })
  // Commune active sans contexte : conserver la ligne et ignorer la colonne du CSV.
  const secondId = '11111111-1111-4111-8111-111111111109'
  await pool.query(
    `INSERT INTO ban.district (id,labels,"updateDate",config,meta,range_validity,"isActive")
     SELECT $1,labels,"updateDate",config,'{"insee":{"cog":"96002"}}',range_validity,true
     FROM ban.district WHERE id = $2`,
    [secondId, districtId],
  )
  const withoutContext = { ...fallbackRow, id_ban_commune: secondId, commune_insee: '96002' }
  enriched = undefined
  await publishConfirmed(merger, 'input', {
    id: 'synthetic-active-without-context',
    rows: [
      {
        ...withoutContext,
        commune_insee: '96001',
        ban_enrich_administrative_context: administrativeUpdate,
      },
    ],
  })
  await waitUntil(
    'optional context',
    async () =>
      Boolean(enriched) && [...deliveries.values()].every((messages) => messages.length === 3),
  )
  for (const messages of deliveries.values()) assert.deepEqual(messages[2], enriched)
  assert.deepEqual(enriched, { id: 'synthetic-active-without-context', rows: [withoutContext] })
  assert.equal((await pool.query('SELECT 1 FROM district_admin.outbox')).rowCount, 0)
})
