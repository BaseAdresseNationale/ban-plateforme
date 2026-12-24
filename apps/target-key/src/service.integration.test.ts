/** Cross-module contract: real BAL consumer, registry transactions and Rascal confirmations.
 * Opt-in only; both containers, their data and broker namespace belong to this harness.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { Pool } from 'pg'
import type { BrokerConfig, Recovery } from 'rascal'
import rascal from 'rascal'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ConnectionConfig, PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed, rabbitExchanges, routingKeys } from '@ban/rabbitmq/pipeline'

import type { Registry } from './consumer.js'
import { createConsumer } from './consumer.js'
import { shutdownFailedBroker } from './index.js'
import { createRabbitConfig, publications, subscriptions } from './rabbitmq.config.js'
import { createRegistry } from './registry.js'

// Seuil réduit uniquement dans ce test pour exercer les frontières sans allouer 128 Mio.
vi.mock('@ban/rabbitmq/pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ban/rabbitmq/pipeline')>()
  return { ...actual, fitsBalMessage: (value: object) => actual.fitsBalMessage(value, 1024) }
})

const enabled = process.env.RUN_TARGET_KEY_SERVICE_TESTS === '1'
const token = randomBytes(6).toString('hex')
const prefix = `target-key-service-${token}`
const namespace = `target_key_${token}`
const deferredDestination = `${prefix}.deferred`
const user = 'target_key_test'
const password = 'synthetic-only'
const images = { postgres: 'postgis/postgis:17-3.4', rabbit: 'rabbitmq:3.13-management' }
const containers: { id: string; name: string; image: string; mount: string }[] = []
let pool: Pool | undefined
let connection: ConnectionConfig | undefined
let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
const testPool = () => {
  assert.ok(pool, 'Expected the isolated target-key pool to be initialized')
  return pool
}
const testBroker = () => {
  assert.ok(broker, 'Expected the isolated target-key broker to be initialized')
  return broker
}
let transient: string | undefined
const events = new EventEmitter()
const records: {
  kind: string
  id: string
  content?: unknown
  attempts?: unknown
  deaths?: unknown
}[] = []

const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

const inspect = (resource: (typeof containers)[number]) => {
  const [state] = JSON.parse(docker('inspect', resource.id))
  expect(state.Id).toBe(resource.id)
  expect(state.Name).toBe(`/${resource.name}`)
  expect(state.Config.Image).toBe(resource.image)
  expect(state.Config.Labels['ban.target-key.service-test']).toBe(token)
  expect(state.HostConfig.Tmpfs[resource.mount]).toBeDefined()
  return state
}

const launch = (kind: keyof typeof images, mount: string, port: string, env: string[]) => {
  const name = `${prefix}-${kind}`
  const id = docker(
    'run',
    '--detach',
    '--pull=never',
    '--name',
    name,
    '--label',
    `ban.target-key.service-test=${token}`,
    '--tmpfs',
    mount,
    '--publish',
    `127.0.0.1::${port}`,
    ...env.flatMap((value) => ['--env', value]),
    images[kind],
  )
  expect(id).toMatch(/^[a-f0-9]{64}$/)
  const resource = { id, name, image: images[kind], mount }
  containers.push(resource)
  const ports = inspect(resource).NetworkSettings.Ports[`${port}/tcp`]
  expect(ports).toHaveLength(1)
  expect(ports[0].HostIp).toBe('127.0.0.1')
  return { resource, port: Number(ports[0].HostPort) }
}

const record = (value: (typeof records)[number]) => {
  records.push(value)
  events.emit('record')
}
const observed = (kind: string, id: string, count = 1, timeout = 5_000) =>
  new Promise<void>((resolve, reject) => {
    const check = () => {
      if (records.filter((value) => value.kind === kind && value.id === id).length < count) return
      clearTimeout(timer)
      events.removeListener('record', check)
      resolve()
    }
    const timer = setTimeout(() => {
      events.removeListener('record', check)
      reject(new Error('Expected isolated service event was not observed'))
    }, timeout)
    events.on('record', check)
    check()
  })
const message = (id: string, name = 'Voie de test') => ({
  id,
  rows: [
    {
      __balRowIndex: 0,
      commune_insee: '96001',
      voie_nom: name,
      numero: 12,
    },
  ],
})
const send = (content: unknown) => publishConfirmed(testBroker(), 'fixtureInput', content)

describe.skipIf(!enabled)('isolated target-key PostgreSQL/RabbitMQ service', () => {
  beforeAll(async () => {
    expect(
      JSON.parse(docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}')),
    ).toMatch(/^unix:\/\//)
    if (process.env.DOCKER_HOST) expect(process.env.DOCKER_HOST).toMatch(/^unix:\/\//)
    for (const image of Object.values(images)) docker('image', 'inspect', image)
    const pg = launch('postgres', '/var/lib/postgresql/data', '5432', [
      `POSTGRES_DB=${namespace}`,
      `POSTGRES_USER=${user}`,
      `POSTGRES_PASSWORD=${password}`,
    ])
    const mq = launch('rabbit', '/var/lib/rabbitmq', '5672', [
      `RABBITMQ_DEFAULT_VHOST=${namespace}`,
      `RABBITMQ_DEFAULT_USER=${user}`,
      `RABBITMQ_DEFAULT_PASS=${password}`,
      // Accélérer seulement le réessai interne du broker jetable après un retour non routable.
      'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=-rabbit dead_letter_worker_publisher_confirm_timeout 1000',
    ])
    pool = new Pool({
      host: '127.0.0.1',
      port: pg.port,
      database: namespace,
      user,
      password,
      max: 4,
      connectionTimeoutMillis: 500,
    })
    let pgReady = false
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline && !pgReady) {
      if (!pgReady) {
        try {
          await pool.query('SELECT 1')
          pgReady = true
        } catch {
          /* Still starting. */
        }
      }
      if (!pgReady) await delay(200)
    }
    expect(pgReady).toBe(true)
    inspect(pg.resource)
    inspect(mq.resource)
    const identity = (await pool.query('SELECT current_database() AS db,current_user AS role'))
      .rows[0]
    expect(identity).toEqual({ db: namespace, role: user })
    await pool.query(
      readFileSync(
        new URL(
          '../../../packages/prisma-client/prisma/migrations/0014_target_key_registry/migration.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    )
    await pool.query(`INSERT INTO target_key.commune(cog,initialized,source)
      VALUES('96001',true,'synthetic-service-fixture')`)

    connection = { hostname: '127.0.0.1', port: mq.port, user, password }
    const config: BrokerConfig = createRabbitConfig(connection, namespace, prefix, 100)
    const scope = config.vhosts?.[namespace]
    assert.ok(scope)
    const deferred = createRabbitConfig(connection, namespace, deferredDestination, 100).vhosts[
      namespace
    ]
    const retry = deferred.publications[publications.retry]
    // Déclarer seulement la source du retour ; la destination sera créée après le TTL.
    const retryQueue = deferred.queues[retry.queue]
    const confirmed = { confirm: true, options: { mandatory: true, persistent: true } }
    scope.queues = {
      ...scope.queues,
      [retry.queue]: retryQueue,
      [`${prefix}.output`]: { options: { durable: true } },
      [`${prefix}.witness`]: { options: { durable: true } },
    }
    scope.bindings = {
      ...scope.bindings,
      fixtureOutput: {
        source: rabbitExchanges.pipeline,
        destination: `${prefix}.output`,
        bindingKey: routingKeys.balEnrichedTargetKey,
      },
      fixtureWitness: {
        source: rabbitExchanges.pipeline,
        destination: `${prefix}.witness`,
        bindingKey: routingKeys.balEnrichedAdministrativeContext,
      },
    }
    scope.publications = {
      ...scope.publications,
      fixtureDeferredRetry: retry,
      fixtureInput: {
        ...confirmed,
        exchange: rabbitExchanges.pipeline,
        routingKey: routingKeys.balEnrichedAdministrativeContext,
      },
      fixtureMissing: {
        ...confirmed,
        exchange: rabbitExchanges.pipeline,
        routingKey: 'fixture.unroutable',
      },
    }
    scope.subscriptions = {
      ...scope.subscriptions,
      fixtureOutput: { queue: `${prefix}.output`, prefetch: 1 },
      fixtureWitness: { queue: `${prefix}.witness`, prefetch: 1 },
      fixtureQuarantine: { queue: `${prefix}.dead-letter`, prefetch: 1 },
    }
    // Probe actual AMQP readiness, not the Docker TCP proxy or an Erlang CLI
    // that could create a cookie before the server. Close every partial broker.
    while (Date.now() < deadline && !broker) {
      try {
        broker = await rascal.BrokerAsPromised.create(config)
      } catch (error) {
        await shutdownFailedBroker(error)
        await delay(200)
      }
    }
    expect(broker).toBeDefined()
    if (!broker) throw new Error('Isolated AMQP service did not become ready')
    broker.on('error', () => record({ kind: 'broker-error', id: '' }))
    for (const [subscription, kind] of [
      ['fixtureOutput', 'output'],
      ['fixtureWitness', 'witness'],
      ['fixtureQuarantine', 'quarantine'],
    ]) {
      const session = await broker.subscribe(subscription)
      session.on('error', () => record({ kind: 'subscription-error', id: '' }))
      session.on('message', (raw, content, ack) => {
        const reason = raw.properties.headers?.['target-key-failure']
        if (kind === 'quarantine' && reason && Buffer.isBuffer(content)) {
          record({
            kind,
            id: JSON.parse(content.toString()).id,
            content: { reason, bytes: content },
          })
        } else {
          record({ kind, id: content.id ?? content.original?.id ?? '', content })
        }
        ack()
      })
    }
    const registry = createRegistry(pool)
    const injected: Registry = {
      async resolve(input, select) {
        if (transient === input.id) {
          transient = undefined
          throw new Error('Synthetic transient registry failure')
        }
        return registry.resolve(input, select)
      },
    }
    const consumer = createConsumer(injected, broker)
    const session = await broker.subscribe(subscriptions.balToTargetKey)
    session.on('error', () => record({ kind: 'subscription-error', id: '' }))
    session.on('message', (raw, content, ack) => {
      assert.ok(Buffer.isBuffer(content))
      const { id } = JSON.parse(content.toString())
      void consumer(
        content,
        raw.properties.headers?.['target-key-attempts'],
        (error?: Error, recovery?: Recovery) => {
          record({
            kind: error ? 'nack' : 'ack',
            id,
            attempts: raw.properties.headers?.['target-key-attempts'],
          })
          return ack(error, recovery)
        },
      ).catch(() => record({ kind: 'consumer-error', id }))
    })
  }, 60_000)

  afterAll(async () => {
    try {
      await broker?.shutdown()
    } finally {
      try {
        await pool?.end()
      } finally {
        for (const container of [...containers].reverse()) {
          inspect(container)
          docker('rm', '--force', container.id)
        }
      }
    }
  }, 30_000)

  it('publishes and replays without duplicate allocations', async () => {
    const content = message('real-nominal')
    await send(content)
    await observed('output', content.id)
    await observed('ack', content.id)
    const output = records.find((value) => value.kind === 'output' && value.id === content.id)
    assert.ok(output)
    expect(output.content).toMatchObject({
      rows: [
        {
          ban_enrich_retained_cle_interop: expect.stringMatching(/^96001_[a-z0-9]{6}_00012$/),
          ban_enrich_ban_target_keys_address: ['96001~VOIE-DE-TEST~12'],
          ban_enrich_legacy_deprecated_id_district: '96001',
          ban_enrich_legacy_deprecated_id_toponym: expect.stringMatching(/^96001_[a-z0-9]{6}$/),
          ban_enrich_legacy_deprecated_id_address:
            expect.stringMatching(/^96001_[a-z0-9]{6}_00012$/),
        },
      ],
    })
    const count = (await testPool().query('SELECT count(*) FROM target_key.code')).rows[0].count
    await send(content)
    await observed('output', content.id, 2)
    await observed('ack', content.id, 2)
    expect((await testPool().query('SELECT count(*) FROM target_key.code')).rows[0].count).toBe(
      count,
    )
    expect(
      records.filter((value) => value.kind === 'output' && value.id === content.id)[1].content,
    ).toEqual(output.content)
  })

  it('accepts a legacy text body and quarantines an object replay with a changed annex', async () => {
    const original = message('legacy-text')
    const { id } = original
    await send(JSON.stringify(original))
    await observed('output', id)
    await observed('ack', id)
    const changed = { id, rows: [{ ...original.rows[0], source: 'other' }] }
    await send(changed)
    await observed('quarantine', id)
    await observed('ack', id, 2)
    expect(
      records.find((value) => value.kind === 'quarantine' && value.id === id)?.content,
    ).toEqual({ reason: 'invalid-or-unavailable-input', original: changed })
    expect(records.filter((value) => value.kind === 'output' && value.id === id)).toHaveLength(1)
  })

  it('isolates an oversized result without committing allocations or losing the source', async () => {
    const id = 'real-capacity'
    const count = async () =>
      (await testPool().query('SELECT count(*) FROM target_key.code')).rows[0].count
    const before = await count()
    const content = { ...message(id, 'Voie volumineuse'), source: '' }
    content.source = 'é'.repeat(Math.floor((1024 - Buffer.byteLength(JSON.stringify(content))) / 2))
    const bytes = Buffer.from(JSON.stringify(content))
    expect(bytes.length).toBeGreaterThanOrEqual(1023)
    expect(bytes.length).toBeLessThanOrEqual(1024)
    await send(content)
    await observed('ack', id)
    await observed('quarantine', id)
    expect(await count()).toBe(before)
    expect(
      records.find((value) => value.kind === 'quarantine' && value.id === id)?.content,
    ).toEqual({ reason: 'invalid-or-unavailable-input', bytes })
    expect(records.some((value) => value.kind === 'output' && value.id === id)).toBe(false)
    expect(
      (await testPool().query('SELECT 1 FROM target_key.request WHERE id=$1', [id])).rows,
    ).toEqual([])
  })

  it('routes a delayed retry only to target-key, then confirms success', async () => {
    transient = 'real-retry'
    await send(message(transient, 'Voie de reprise'))
    await observed('ack', 'real-retry', 2)
    await observed('output', 'real-retry')
    await observed('witness', 'real-retry')
    expect(
      records.filter((value) => value.kind === 'witness' && value.id === 'real-retry'),
    ).toHaveLength(1)
    expect(
      records
        .filter((value) => value.kind === 'ack' && value.id === 'real-retry')
        .map((value) => value.attempts),
    ).toEqual([undefined, 1])
  })

  it('retains the expired retry until the isolated receiver becomes available', async () => {
    assert.ok(connection)
    const rabbit = containers.find((resource) => resource.image === images.rabbit)
    assert.ok(rabbit)
    inspect(rabbit)
    const deferred = createRabbitConfig(connection, namespace, deferredDestination, 100).vhosts[
      namespace
    ]
    const retry = deferred.publications[publications.retry]
    const content = message('real-deferred-return')

    await publishConfirmed(testBroker(), 'fixtureDeferredRetry', content, {
      'target-key-attempts': 2,
    })
    // Wait for the broker to pick up the expired message while the route is unavailable.
    await delay(350)
    const queues = JSON.parse(
      docker(
        'exec',
        rabbit.id,
        'rabbitmqctl',
        '-q',
        'list_queues',
        '-p',
        namespace,
        '--formatter=json',
        'name',
        'type',
        'messages_ready',
      ),
    )
    expect(queues).not.toContainEqual(expect.objectContaining({ name: deferredDestination }))
    expect(queues).toContainEqual(
      expect.objectContaining({
        name: retry.queue,
        type: 'quorum',
        messages_ready: 0,
      }),
    )

    const receiver = await rascal.BrokerAsPromised.create({
      vhosts: {
        [namespace]: {
          connection,
          queues: { [deferredDestination]: deferred.queues[deferredDestination] },
          subscriptions: { returned: { queue: deferredDestination, prefetch: 1 } },
        },
      },
    })
    try {
      const session = await receiver.subscribe('returned')
      session.on('message', (raw, returned, ack) => {
        record({
          kind: 'deferred-return',
          id: returned.id,
          content: returned,
          attempts: raw.properties.headers?.['target-key-attempts'],
          deaths: raw.properties.headers?.['x-death'],
        })
        ack()
      })
      await observed('deferred-return', content.id, 1, 25_000)
      expect(records).toContainEqual({
        kind: 'deferred-return',
        id: content.id,
        content,
        attempts: 2,
        deaths: expect.arrayContaining([
          expect.objectContaining({ queue: retry.queue, reason: 'expired' }),
        ]),
      })
    } finally {
      await receiver.shutdown()
    }
  }, 45_000)

  it('quarantines invalid content before acknowledging', async () => {
    await send({ id: 'real-invalid', rows: [] })
    await observed('quarantine', 'real-invalid')
    await observed('ack', 'real-invalid')
    expect(records.some((value) => value.kind === 'output' && value.id === 'real-invalid')).toBe(
      false,
    )
  })

  it('requeues when both result and recovery cannot route', async () => {
    const unroutable: PublishBroker = {
      config: testBroker().config,
      publish: (_name, content, options) =>
        testBroker().publish('fixtureMissing', content, options),
    }
    await expect(publishConfirmed(testBroker(), 'fixtureMissing', {})).rejects.toThrow(
      /not confirmed/,
    )
    const ack = vi.fn()
    await createConsumer(createRegistry(testPool()), unroutable)(message('real-unroutable'), 0, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
    expect(ack).not.toHaveBeenCalledWith()
    expect(
      (
        await testPool().query('SELECT count(*) FROM target_key.request WHERE id=$1', [
          'real-unroutable',
        ])
      ).rows[0].count,
    ).toBe('1')
    expect(records.filter((value) => value.kind.endsWith('error'))).toEqual([])
  })
})
