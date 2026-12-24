/** Owned, synthetic integration infrastructure shared by the test and human recipe.
 * Parser, merger, writer and API use their compiled service entry points.
 * All five enrichers process synthetic data, including an isolated SQLite Gazetteer.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { type Socket, createConnection, createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { MongoClient } from 'mongodb'
import { Pool } from 'pg'
import type { BrokerConfig } from 'rascal'
import rascal from 'rascal'

import { publishConfirmed, routingKeys, shutdownFailedBroker } from '@ban/rabbitmq/pipeline'
import { lookupCollections } from '@ban/shared-lib'

import { createAdministrativeConsumer } from '../../../ban-district-admin/src/consumer.js'
import type { AdministrativeReference } from '../../../ban-district-admin/src/context.js'
import { contentHash, fileKinds, referenceUrl } from '../../../ban-district-admin/src/context.js'
import { createContextOutbox } from '../../../ban-district-admin/src/outbox.js'
import {
  publications as adminPublications,
  subscriptions as adminSubscriptions,
  createAdministrativeRabbitConfig,
} from '../../../ban-district-admin/src/rabbitmq.config.js'
import { createDistrictRepository } from '../../../ban-district-admin/src/repository.js'
import { startPostalWorker } from '../../../postal-code/src/worker.js'
import { createConsumer as createTargetConsumer } from '../../../target-key/src/consumer.js'
import {
  createRabbitConfig as createTargetRabbitConfig,
  subscriptions as targetSubscriptions,
} from '../../../target-key/src/rabbitmq.config.js'
import { createRegistry } from '../../../target-key/src/registry.js'

export const fixtureIds = [1, 2, 3, 4, 5].map(
  (n) => `00000000-0000-4000-8000-${String(96000 + n).padStart(12, '0')}`,
)
// One UUID has letters and appears in both cases in two position rows of the CSV.
fixtureIds[2] = '000000ab-0000-4000-8000-000000096003'
export const secondaryIds = [101, 102, 103].map(
  (n) => `00000000-0000-4000-8000-${String(96000 + n).padStart(12, '0')}`,
)
export const fixtureCsv = readFileSync(
  new URL('../fixtures/lookup-bal.csv', import.meta.url),
  'utf8',
)
const root = fileURLToPath(new URL('../../../..', import.meta.url))
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
export const waitFor = async (check: () => boolean | Promise<boolean>, duration = 20000) => {
  const deadline = Date.now() + duration
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(50)
  }
  throw new Error('Owned lookup pipeline condition timed out')
}
// A loopback-only cut affects the API's own sockets, never a worker's or the broker itself.
async function apiLink(target: number, stoppers: (() => Promise<unknown>)[], silent = false) {
  const sockets = new Set<Socket>()
  let enabled = false
  const server = createServer((client) => {
    if (!enabled) {
      if (!silent) return client.destroy()
      // Silence during AMQP negotiation rather than an immediate TCP refusal.
      sockets.add(client)
      client.on('error', () => client.destroy())
      client.on('close', () => sockets.delete(client))
      client.resume()
      return
    }
    const service = createConnection(target, '127.0.0.1')
    for (const socket of [client, service]) {
      sockets.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => {
        sockets.delete(socket)
        client.destroy()
        service.destroy()
      })
    }
    service.pipe(client).pipe(service)
  })
  const set = (open: boolean) => {
    enabled = open
    for (const socket of sockets) socket.destroy()
  }
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', done)
  })
  stoppers.push(async () => {
    set(false)
    await new Promise<void>((done) => server.close(() => done()))
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object' && address.address === '127.0.0.1')
  return { port: address.port, set }
}

/** Le hook de fin reçoit stop avant la première acquisition, même si le démarrage expire. */
export function startTestPipeline(cutApiLinks = false) {
  const controller = new AbortController()
  const ready = Promise.resolve().then(() =>
    createPipelineFixture({ cutApiLinks, signal: controller.signal }),
  )
  const stop = async () => {
    controller.abort()
    try {
      // Si l'initialisation échoue, elle a déjà appelé son propre nettoyage.
      const fixture = await ready.catch(() => undefined)
      await fixture?.stop()
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  }
  const interrupt = () => {
    process.exitCode = 1
    void stop().catch(() => console.error('[lookup-pipeline] Cleanup failed'))
  }
  process.on('SIGINT', interrupt)
  process.on('SIGTERM', interrupt)
  return { ready, stop }
}

export async function createPipelineFixture({
  cutApiLinks = false,
  signal,
}: {
  cutApiLinks?: boolean
  signal?: AbortSignal
} = {}) {
  signal?.throwIfAborted()
  const waitReady = async (check: () => Promise<boolean>) =>
    waitFor(async () => {
      signal?.throwIfAborted()
      try {
        return await check()
      } catch {
        return false
      }
    }, 45000)
  for (const name of ['.env', 'packages/prisma-client/.env'])
    assert.equal(existsSync(`${root}/${name}`), false, 'Personal environment must be absent')
  assert.match(
    JSON.parse(docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')),
    /^unix:\/\//,
  )
  if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:\/\//)
  const suffix = randomBytes(6).toString('hex'),
    namespace = `ban_lookup_http_${suffix}`,
    label = `lookup-http-${suffix}`
  const resources = [
    {
      name: `ban-lookup-http-test-${suffix}-pg`,
      image: 'postgis/postgis:17-3.4',
      port: '5432',
      storage: ['/var/lib/postgresql/data'],
      id: '',
    },
    {
      name: `ban-lookup-http-test-${suffix}-rabbit`,
      image: 'rabbitmq:3.13-management',
      port: '5672',
      storage: ['/var/lib/rabbitmq'],
      id: '',
    },
    {
      name: `ban-lookup-http-test-${suffix}-mongo`,
      image: 'mongo:6',
      port: '27017',
      storage: ['/data/db', '/data/configdb'],
      id: '',
    },
  ]
  type Resource = (typeof resources)[number]
  const attempted: Resource[] = []
  const inspect = (resource: Resource) => {
    assert.match(resource.id, /^[a-f0-9]{64}$/)
    const [state] = JSON.parse(docker('inspect', resource.id))
    assert.equal(state.Id, resource.id)
    assert.equal(state.Name, `/${resource.name}`)
    assert.equal(state.Config.Image, resource.image)
    assert.equal(state.Config.Labels['ban.lookup.http-test'], label)
    for (const storage of resource.storage)
      assert.ok(Object.hasOwn(state.HostConfig.Tmpfs, storage))
    assert.ok(state.Mounts.every((mount: { Type: string }) => mount.Type !== 'volume'))
    return state
  }
  const port = (resource: Resource) => {
    const bindings = inspect(resource).NetworkSettings.Ports[`${resource.port}/tcp`]
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0].HostIp, '127.0.0.1')
    return Number(bindings[0].HostPort)
  }
  let pool: Pool | undefined,
    mongo: MongoClient | undefined,
    broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
  const stoppers: (() => Promise<unknown>)[] = []
  let apiDirectory: string | undefined
  let api: ReturnType<typeof spawn> | undefined
  let apiExited: Promise<void> | undefined
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= (async () => {
      if (api && api.exitCode === null && api.signalCode === null) {
        const active = api
        const force = setTimeout(() => active.kill('SIGKILL'), 5000)
        active.kill('SIGTERM')
        try {
          await apiExited
        } finally {
          clearTimeout(force)
        }
      }
      let cleanupError: unknown
      for (const close of stoppers.reverse()) {
        try {
          await close()
        } catch (error) {
          cleanupError ??= error
        }
      }
      try {
        await broker?.shutdown()
      } catch (error) {
        cleanupError ??= error
      }
      try {
        await mongo?.close()
      } catch (error) {
        cleanupError ??= error
      }
      try {
        await pool?.end()
      } catch (error) {
        cleanupError ??= error
      }
      if (apiDirectory) {
        try {
          await rm(apiDirectory, { recursive: true, force: true })
        } catch (error) {
          cleanupError ??= error
        }
      }
      for (const resource of attempted.slice().reverse()) {
        try {
          // The daemon may have created the container before the CLI lost its response.
          if (!resource.id) {
            resource.id = docker(
              'ps',
              '-aq',
              '--no-trunc',
              '--filter',
              `label=ban.lookup.http-test=${label}`,
              '--filter',
              `name=^/${resource.name}$`,
            )
            if (!resource.id) continue
          }
          inspect(resource)
          docker('rm', '--force', resource.id)
          console.info(`[lookup-pipeline] removed ${resource.name} ${resource.id}`)
        } catch (error) {
          cleanupError ??= error
        }
      }
      if (cleanupError) throw cleanupError
    })())
  try {
    for (const resource of resources) docker('image', 'inspect', resource.image)
    for (const resource of resources) {
      await delay(0, undefined, { signal })
      const extra =
        resource.port === '5432'
          ? [
              '--env',
              `POSTGRES_DB=${namespace}`,
              '--env',
              'POSTGRES_USER=lookup_test',
              '--env',
              'POSTGRES_PASSWORD=lookup-test-only',
            ]
          : resource.port === '5672'
            ? [
                '--env',
                'RABBITMQ_DEFAULT_USER=lookup_test',
                '--env',
                'RABBITMQ_DEFAULT_PASS=lookup-test-only',
                '--env',
                'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=+S 2:2 +SDcpu 1 +SDio 1',
                '--env',
                'RABBITMQ_CTL_ERL_ARGS=+S 1:1',
              ]
            : [
                '--env',
                'MONGO_INITDB_ROOT_USERNAME=lookup_owner',
                '--env',
                'MONGO_INITDB_ROOT_PASSWORD=lookup-test-only',
              ]
      attempted.push(resource)
      resource.id = docker(
        'create',
        '--pull=never',
        '--name',
        resource.name,
        '--label',
        `ban.lookup.http-test=${label}`,
        '--publish',
        `127.0.0.1::${resource.port}`,
        ...resource.storage.flatMap((storage) => ['--tmpfs', storage]),
        ...extra,
        resource.image,
      )
      console.info(`[lookup-pipeline] created ${resource.name} ${resource.id}`)
      inspect(resource)
      docker('start', resource.id)
    }
    const pgPort = port(resources[0]),
      rabbitPort = port(resources[1]),
      mongoPort = port(resources[2])
    const pgUrl = `postgresql://lookup_test:lookup-test-only@127.0.0.1:${pgPort}/${namespace}?schema=ban`
    const mongoOwner = `mongodb://lookup_owner:lookup-test-only@127.0.0.1:${mongoPort}/${namespace}?authSource=admin`
    pool = new Pool({
      connectionString: pgUrl,
      connectionTimeoutMillis: 1000,
      query_timeout: 10000,
      max: 8,
    })
    const activePool = pool
    await waitReady(async () => {
      await activePool.query('SELECT 1')
      return true
    })
    const verifyDatabase = async () => {
      signal?.throwIfAborted()
      port(resources[0])
      assert.deepEqual(
        (await activePool.query('SELECT current_database() AS db,current_user AS role')).rows[0],
        { db: namespace, role: 'lookup_test' },
      )
    }
    await verifyDatabase()
    const migrated = spawnSync(
      process.execPath,
      [
        `${root}/node_modules/prisma/build/index.js`,
        'migrate',
        'deploy',
        '--config',
        `${root}/packages/prisma-client/prisma.config.ts`,
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          PG_URL: pgUrl,
          PGSSLMODE: 'disable',
          PRISMA_ENGINES_MIRROR: 'http://127.0.0.1:1',
          CHECKPOINT_DISABLE: '1',
          NODE_OPTIONS: '',
        },
        encoding: 'utf8',
        timeout: 30000,
      },
    )
    assert.equal(migrated.status, 0, 'Owned synthetic database migration failed')
    await verifyDatabase()
    for (const [districtId, cog] of [
      [fixtureIds[0], '96001'],
      [secondaryIds[0], '96002'],
    ]) {
      await activePool.query(
        `INSERT INTO ban.district(id,labels,"updateDate",config,meta,range_validity,"isActive")
        VALUES($1::uuid,ARRAY['{"isoCode":"fra","value":"Commune fictive"}'::jsonb],'2026-01-01','{}',
        $2::jsonb,tstzrange('2026-01-01',NULL),true)`,
        [districtId, JSON.stringify({ insee: { cog } })],
      )
    }
    const reference: AdministrativeReference = {
      name: '@etalab/decoupage-administratif',
      version: '0.0.0',
      millesime: '2026',
      files: Object.fromEntries(
        fileKinds.map((name) => [
          name,
          { url: referenceUrl('0.0.0', name), sha256: 'a'.repeat(64) },
        ]),
      ) as AdministrativeReference['files'],
    }
    const context = {
      code: '96001',
      name: 'Commune fictive',
      type: 'commune',
      department: { code: '96', name: 'Département fictif' },
      region: { code: '99', name: 'Région fictive' },
      population: 42,
    }
    const repository = createDistrictRepository(activePool)
    const saveContext = async (population: number, districtId = fixtureIds[0], cog = '96001') => {
      await verifyDatabase()
      const next = {
        ...context,
        population,
        code: cog,
        name: cog === '96002' ? 'Commune fictive deux' : context.name,
      }
      assert.equal(
        await repository.save(
          districtId,
          cog,
          {
            sourceCog: cog,
            reference,
            context: next,
            contentHash: contentHash(reference, next),
          },
          true,
        ),
        'updated',
      )
    }
    await saveContext(42)
    await saveContext(21, secondaryIds[0], '96002')
    await activePool.query(
      `INSERT INTO target_key.commune(cog,initialized,source) VALUES('96001',true,'synthetic-lookup-pipeline'),('96002',true,'synthetic-lookup-pipeline')`,
    )
    await activePool.query(
      `INSERT INTO postal.datanova("inseeCom","postalCodes","libelleAcheminementWithPostalCodes") VALUES('96001',ARRAY['96001'],'{"96001":"COMMUNE FICTIVE"}'),('96002',ARRAY['96002'],'{"96002":"COMMUNE FICTIVE DEUX"}')`,
    )
    await activePool.query(`INSERT INTO postal.postal_area("inseeCom","postalCode",geometry)
      SELECT '96001','96001',ST_Buffer(ST_Transform(ST_SetSRID(ST_MakePoint(2,46),4326),2154),50000)
      UNION ALL SELECT '96002','96002',ST_Buffer(ST_Transform(ST_SetSRID(ST_MakePoint(2,46),4326),2154),50000)`)
    await waitReady(async () => {
      docker('exec', resources[1].id, 'rabbitmq-diagnostics', '-q', 'check_running')
      docker('exec', resources[1].id, 'rabbitmq-diagnostics', '-q', 'check_port_connectivity')
      return true
    })
    mongo = new MongoClient(mongoOwner, {
      serverSelectionTimeoutMS: 1000,
      readPreference: 'primary',
    })
    const activeMongo = mongo
    await waitReady(async () => {
      await activeMongo.connect()
      await activeMongo.db(namespace).command({ ping: 1 })
      return true
    })
    port(resources[2])
    const db = activeMongo.db(namespace)
    assert.equal(db.databaseName, namespace)
    await db.command({
      createRole: 'lookupReader',
      privileges: [
        lookupCollections.aliases,
        lookupCollections.manifests,
        lookupCollections.documents,
      ].map((collection) => ({ resource: { db: namespace, collection }, actions: ['find'] })),
      roles: [],
    })
    await db.command({
      createUser: 'lookup_reader',
      pwd: 'lookup-test-only',
      roles: [{ role: 'lookupReader', db: namespace }],
    })
    const connection = {
      protocol: 'amqp' as const,
      hostname: '127.0.0.1',
      port: rabbitPort,
      user: 'lookup_test',
      password: 'lookup-test-only',
    }
    const rabbitEnv = {
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: String(rabbitPort),
      RABBITMQ_USER: 'lookup_test',
      RABBITMQ_PASSWORD: 'lookup-test-only',
      RABBITMQ_VHOST: '/',
    }
    const configs = [
      createAdministrativeRabbitConfig(connection, '/', undefined, 50),
      createTargetRabbitConfig(connection, '/', undefined, 50),
    ]
    const vhost = {
      connection,
      exchanges: {},
      queues: {},
      bindings: {},
      subscriptions: {},
      publications: {},
    }
    const config = { vhosts: { '/': vhost } } satisfies BrokerConfig
    for (const source of configs.map((item) => item.vhosts['/']))
      for (const field of [
        'exchanges',
        'queues',
        'bindings',
        'subscriptions',
        'publications',
      ] as const)
        Object.assign(vhost[field], source[field])
    const queues = {
      parsed: 'ban.lookup-http-parsed',
      observe: 'ban.lookup-http-observe',
      ready: 'ban.lookup-http-ready',
      accepted: 'ban.lookup-http-accepted',
    }
    Object.assign(
      vhost.queues,
      Object.fromEntries(
        [...Object.values(queues), 'ban.postal-code.dead-letter'].map((queue) => [
          queue,
          { assert: true, options: { durable: true } },
        ]),
      ),
    )
    for (const [name, queue, key] of [
      ['parsed', queues.parsed, 'bal.parsed'],
      ['observe', queues.observe, 'bal.enriched.*'],
      ['ready', queues.ready, 'bal.ready'],
      ['accepted', queues.accepted, routingKeys.balLookupAccepted],
    ]) {
      Object.assign(vhost.bindings, {
        [`fixture-${name}`]: { source: 'ban.pipeline', destination: queue, bindingKey: key },
      })
      Object.assign(vhost.subscriptions, { [`fixture-${name}`]: { queue, prefetch: 1 } })
    }
    Object.assign(vhost.publications, {
      'fixture-parsed': {
        exchange: 'ban.pipeline',
        routingKey: 'bal.parsed',
        confirm: true,
        options: { persistent: true, mandatory: true },
      },
    })
    for (const [name, queue] of [
      ['postal', 'ban.postal-code.dead-letter'],
      ['admin', 'ban.ban-district-admin.dead-letter'],
      ['target', 'ban.target-key.dead-letter'],
    ])
      Object.assign(vhost.subscriptions, { [`fixture-failed-${name}`]: { queue, prefetch: 1 } })
    try {
      signal?.throwIfAborted()
      broker = await rascal.BrokerAsPromised.create(config)
    } catch (error) {
      await shutdownFailedBroker(error)
      throw error
    }
    broker.on('error', () => {})
    const activeBroker = broker
    const observed: { id: string; service: string; identities?: Record<string, unknown>[] }[] = [],
      failures: { stage: string; original?: { id?: string }; reason?: string }[] = [],
      parsed: Record<string, unknown>[] = [],
      ready: unknown[] = [],
      accepted: Record<string, unknown>[] = []
    const subscribe = async (
      name: string,
      handler: (
        content: Record<string, unknown>,
        message: {
          fields: { routingKey: string }
          properties: { headers?: Record<string, unknown> }
        },
        ack: (error?: Error, recovery?: unknown) => unknown,
      ) => Promise<void> | void,
    ) => {
      signal?.throwIfAborted()
      const subscription = await activeBroker.subscribe(name)
      subscription.on('error', () => {})
      subscription.on('message', (message, content, ack) => {
        void Promise.resolve(handler(content, message, ack)).catch(() => {
          failures.push({ stage: name, reason: 'fixture-handler-failed' })
          ack(new Error('Owned fixture requires retry'))
        })
      })
    }
    await subscribe(adminSubscriptions.enrich, (content, message, ack) =>
      createAdministrativeConsumer(repository, activeBroker)(
        content,
        message.properties.headers?.['administrative-attempts'],
        ack,
      ),
    )
    const target = createTargetConsumer(createRegistry(activePool), activeBroker)
    await subscribe(targetSubscriptions.balToTargetKey, (content, message, ack) =>
      target(content, message.properties.headers?.['target-key-attempts'], ack),
    )
    await subscribe('fixture-parsed', (content, _message, ack) => {
      parsed.push(content)
      ack()
    })
    await subscribe('fixture-observe', (content, message, ack) => {
      const service = message.fields.routingKey.split('.').pop() ?? ''
      let identities: Record<string, unknown>[] | undefined
      if (service === 'target-key') {
        assert.ok(Array.isArray(content.rows))
        identities = content.rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([field]) =>
                field.startsWith('ban_enrich_legacy_deprecated_id_') ||
                field.startsWith('ban_enrich_ban_target_keys_'),
            ),
          ),
        )
      }
      observed.push({
        id: String(content.id),
        service,
        identities,
      })
      ack()
    })
    await subscribe('fixture-ready', (content, _message, ack) => {
      ready.push(content)
      ack()
    })
    await subscribe('fixture-accepted', (content, _message, ack) => {
      accepted.push(content)
      ack()
    })
    for (const stage of ['postal', 'admin', 'target'])
      await subscribe(`fixture-failed-${stage}`, (content, _message, ack) => {
        failures.push({ stage, ...content })
        ack()
      })
    stoppers.push(
      await startPostalWorker({
        env: { ...rabbitEnv, PG_URL: pgUrl, POSTAL_CODE_RETRY_DELAY_MS: '50' },
        loadPool: async () =>
          new Pool({
            connectionString: pgUrl,
            connectionTimeoutMillis: 1000,
            query_timeout: 10000,
          }),
        report: () => {},
      }),
    )
    apiDirectory = await mkdtemp(path.join(os.tmpdir(), 'ban-lookup-api-'))
    const dataRoot = apiDirectory
    const data = path.join(dataRoot, 'data')
    await mkdir(data)
    const gazetteerPath = path.join(data, 'gazetteer.sqlite')
    const sqlite = new DatabaseSync(gazetteerPath)
    try {
      // A valid historical contour away from the test BAL exercises a real negative lookup.
      sqlite.exec('CREATE TABLE keyv (key TEXT PRIMARY KEY, value TEXT)')
      const insert = sqlite.prepare('INSERT INTO keyv VALUES (?, ?)')
      insert.run(
        'keyv:items',
        JSON.stringify({ value: [{ id: 'item_0', bbox: [0, 0, 1, 1] }], expires: null }),
      )
      insert.run(
        'keyv:item_0',
        JSON.stringify({
          value: {
            nom: 'Ancienne commune fictive',
            code: '96003',
            type: 'commune-ancienne',
            contour: {
              type: 'Polygon',
              coordinates: [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 0],
                ],
              ],
            },
          },
          expires: null,
        }),
      )
    } finally {
      sqlite.close()
    }
    const serviceEnv = {
      GAZETTEER_DB_PATH: gazetteerPath,
      GAZETTEER_DOWNLOAD_MODE: 'never',
      PATH: process.env.PATH,
      PG_URL: pgUrl,
      PG_HOST: '127.0.0.1',
      PG_PORT: String(pgPort),
      PG_DB: namespace,
      PG_USER: 'lookup_test',
      PG_PASSWORD: 'lookup-test-only',
      MONGO_URI: mongoOwner,
      MONGO_HOST: '127.0.0.1',
      MONGO_PORT: String(mongoPort),
      MONGO_DB: namespace,
      MERGER_MONGO_URL: mongoOwner,
      MERGER_MONGO_DB: namespace,
      LOOKUP_ENABLED: '1',
      ...rabbitEnv,
    }
    const startService = async (name: string) => {
      signal?.throwIfAborted()
      const entry = `${root}/apps/${name}/dist/index.js`
      assert.ok(existsSync(entry), `Build ${name} before running the lookup recipe`)
      const child = spawn(process.execPath, [entry], {
        cwd: name === 'old-district' ? dataRoot : root,
        env: serviceEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let spawnFailed = false
      const exited = new Promise<void>((done) => {
        child.once('exit', () => done())
        child.once('error', () => {
          spawnFailed = true
          done()
        })
      })
      stoppers.push(async () => {
        if (spawnFailed || child.exitCode !== null || child.signalCode !== null) return
        const force = setTimeout(() => child.kill('SIGKILL'), 5000)
        child.kill('SIGTERM')
        try {
          await exited
        } finally {
          clearTimeout(force)
        }
      })
      let ready = false
      let buffer = ''
      child.stdout?.on('data', (chunk) => {
        buffer = (buffer + String(chunk)).slice(-1024)
        ready ||= buffer.includes('En écoute')
      })
      child.stderr?.resume()
      await waitFor(() => {
        signal?.throwIfAborted()
        assert.equal(spawnFailed, false, `Owned ${name} could not start`)
        assert.equal(child.exitCode, null, `Owned ${name} exited before readiness`)
        assert.equal(child.signalCode, null, `Owned ${name} was interrupted`)
        return ready
      }, 45_000)
    }
    for (const service of ['ban-core-writer', 'merger', 'beautifier', 'old-district', 'bal-parser'])
      await startService(service)

    signal?.throwIfAborted()
    const links = cutApiLinks
      ? {
          mongodb: await apiLink(mongoPort, stoppers),
          postgresql: await apiLink(pgPort, stoppers),
          rabbitmq: await apiLink(rabbitPort, stoppers, true),
        }
      : undefined
    const mongoApiPort = links?.mongodb.port ?? mongoPort
    const pgApiUrl = new URL(pgUrl)
    pgApiUrl.port = String(links?.postgresql.port ?? pgPort)
    pgApiUrl.searchParams.set('application_name', `lookup_api_${suffix}`)
    const mongoRead = `mongodb://lookup_reader:lookup-test-only@127.0.0.1:${mongoApiPort}/${namespace}?authSource=${namespace}`
    const apiEntry = `${root}/apps/ban-core-api/dist/index.js`
    assert.ok(existsSync(apiEntry), 'Build the API before running the lookup recipe')
    api = spawn(process.execPath, [apiEntry], {
      cwd: apiDirectory,
      env: {
        PATH: process.env.PATH,
        NODE_OPTIONS: '',
        PG_URL: pgApiUrl.href,
        PG_HOST: '127.0.0.1',
        PG_PORT: pgApiUrl.port,
        PG_DB: namespace,
        PG_USER: 'lookup_test',
        PG_PASSWORD: 'lookup-test-only',
        MONGO_URI: mongoRead,
        MONGO_HOST: '127.0.0.1',
        MONGO_PORT: String(mongoApiPort),
        MONGO_DB: namespace,
        ...rabbitEnv,
        RABBITMQ_PORT: String(links?.rabbitmq.port ?? rabbitPort),
        BAN_CORE_API_HOST: '127.0.0.1',
        BAN_CORE_API_PORT: '0',
        EXPORT_STORAGE: 'local',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const activeApi = api
    activeApi.stderr?.resume()
    const apiOutput = activeApi.stdout
    assert.ok(apiOutput)
    apiExited = new Promise<void>((done) => {
      activeApi.once('exit', () => done())
      activeApi.once('error', () => done())
    })
    const base = await new Promise<string>((done, reject) => {
      signal?.throwIfAborted()
      let output = ''
      const timer = setTimeout(() => reject(new Error('Owned API startup timed out')), 15000)
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(new Error('Owned API startup cancelled'))
        },
        { once: true },
      )
      activeApi.once('error', () => {
        clearTimeout(timer)
        reject(new Error('Owned API could not start'))
      })
      activeApi.once('exit', () => {
        clearTimeout(timer)
        reject(new Error('Owned API exited before readiness'))
      })
      apiOutput.on('data', (chunk) => {
        output = (output + chunk.toString()).slice(-1024)
        const match = /HTTP 127\.0\.0\.1:(\d+)/.exec(output)
        if (match) {
          clearTimeout(timer)
          done(`http://127.0.0.1:${match[1]}`)
        }
      })
    })
    const get = async (id: string) => {
      const response = await fetch(`${base}/api/lookup/v1/${encodeURIComponent(id)}`)
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }
    const manifest = (districtId = fixtureIds[0]) =>
      db
        .collection<{
          _id: string
          versionId: string
          generation: number
          administrativeRevision: number
        }>(lookupCollections.manifests)
        .findOne({ _id: districtId })
    const submit = async (csv = fixtureCsv) => {
      const previous = parsed.length
      const response = await fetch(`${base}/bal/text`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: csv,
      })
      assert.equal(response.status, 202)
      await response.arrayBuffer()
      await waitFor(() => parsed.length > previous)
      return String(parsed[parsed.length - 1].id)
    }
    const replay = async (id: string) => {
      const source = parsed.find((item) => item.id === id)
      assert.ok(source)
      await publishConfirmed(activeBroker, 'fixture-parsed', source)
    }
    const waitForMerger = async () => {
      const rabbit = resources[1]
      inspect(rabbit)
      await waitFor(() => {
        const stats: {
          name: string
          messages_ready: number
          messages_unacknowledged: number
          consumers: number
        }[] = JSON.parse(
          docker(
            'exec',
            rabbit.id,
            'rabbitmqctl',
            '-q',
            'list_queues',
            'name',
            'messages_ready',
            'messages_unacknowledged',
            'consumers',
            '--formatter=json',
          ),
        )
        const drained = (name: string, consumers: number) => {
          const queue = stats.find((item) => item.name === name)
          assert.ok(queue, name)
          assert.equal(queue.consumers, consumers, name)
          return queue.messages_ready === 0 && queue.messages_unacknowledged === 0
        }
        if (!drained('ban.merger', 1)) return false
        assert.ok(drained('ban.merger.quarantine.v1', 0), 'Unexpected merger quarantine')
        return drained(queues.ready, 1)
      })
    }
    const postalReference = async (labelValue: string | null, cog = '96001') => {
      await verifyDatabase()
      await activePool.query(
        'UPDATE postal.datanova SET "libelleAcheminementWithPostalCodes"=$1::jsonb WHERE "inseeCom"=$2',
        [JSON.stringify({ [cog]: labelValue }), cog],
      )
    }
    const apiSqlConnections = async () => {
      await verifyDatabase()
      const result = await activePool.query(
        'SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name=$1',
        [`lookup_api_${suffix}`],
      )
      return Number(result.rows[0].count)
    }
    const refresh = async (population: number) => {
      await saveContext(population)
      assert.equal(
        await createContextOutbox(activePool).deliverOne((update) =>
          publishConfirmed(activeBroker, adminPublications.updated, update),
        ),
        true,
      )
    }
    signal?.throwIfAborted()
    return {
      base,
      links,
      get,
      submit,
      replay,
      waitForMerger,
      postalReference,
      apiSqlConnections,
      refresh,
      manifest,
      observed,
      failures,
      ready,
      accepted,
      parsed,
      db,
      stop,
      namespace,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
