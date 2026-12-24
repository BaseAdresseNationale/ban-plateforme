import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

import type { Db, MongoClient } from 'mongodb'
import rascal from 'rascal'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  publishConfirmed,
  rabbitExchanges,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

import { registerAccepted } from './admission.js'
import { lookupStorageCollections as lookupCollections } from './mongo-store.js'
import { createLookupRabbitConfig } from './rabbitmq.config.js'
import { fixtureAdmin, fixtureBal, fixtureIds } from './test-support/fixture.js'
import { createLookupTestResources } from './test-support/test-resources.js'
import { startLookupWriter } from './worker.js'

it('uses primary reads and majority writes for the cache on a shared database', async () => {
  const collection = vi.fn(() => ({ createIndex: vi.fn() }))
  const broker = {
    on: vi.fn(),
    subscribe: async () => ({ on: vi.fn() }),
    shutdown: vi.fn(),
  }
  const stop = await startLookupWriter({
    db: { collection } as unknown as Db,
    env: {
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: '1',
      RABBITMQ_USER: 'synthetic',
      RABBITMQ_PASSWORD: 'synthetic',
    },
    createBroker: async () =>
      broker as unknown as Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>>,
  })
  await stop()
  expect(collection).toHaveBeenCalledWith('administrativeContexts', {
    readPreference: 'primary',
    writeConcern: { w: 'majority' },
  })
})

it('binds Lookup to the accepted writer output rather than the merger output', () => {
  const config = createLookupRabbitConfig({ hostname: '127.0.0.1', port: 1 })
  expect(config.vhosts?.['/']?.bindings).toMatchObject({
    lookupInput: { bindingKey: 'bal.lookup.accepted' },
  })
})

it('preserves both retries until RabbitMQ confirms the return to their source queue', () => {
  const queues = createLookupRabbitConfig({ hostname: '127.0.0.1', port: 1 }).vhosts?.['/']?.queues
  for (const name of ['ban.lookup-writer', 'ban.lookup-writer.administrative']) {
    expect(queues).toMatchObject({
      [`${name}.retry`]: {
        options: {
          durable: true,
          messageTtl: 30_000,
          deadLetterExchange: '',
          deadLetterRoutingKey: name,
          arguments: {
            'x-queue-type': 'quorum',
            'x-dead-letter-strategy': 'at-least-once',
            'x-overflow': 'reject-publish',
          },
        },
      },
    })
  }
})

it('imports lookup writer without configuration, pool, broker or listener initialization', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `import net from 'node:net';net.Server.prototype.listen=()=>{throw new Error('Unexpected listen')};net.Socket.prototype.connect=()=>{throw new Error('Unexpected connect')};await import('./src/lookup/worker.ts');console.log('IMPORT_OK')`,
    ],
    {
      cwd: new URL('../..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10_000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})
const enabled = process.env.RUN_LOOKUP_WORKER_TESTS === '1'
describe.skipIf(!enabled)('real lookup worker with disposable Mongo and RabbitMQ', () => {
  const resources = createLookupTestResources()
  let client: MongoClient,
    broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>>,
    stop: (() => Promise<void>) | undefined
  const quarantined: unknown[] = []
  const dbName = `lookup_worker_${resources.token}`
  beforeAll(async () => {
    client = await resources.mongo()
    const { vhost, ...connection } = await resources.rabbit()
    stop = await startLookupWriter({
      db: client.db(dbName),
      env: {
        RABBITMQ_HOST: connection.hostname,
        RABBITMQ_PORT: String(connection.port),
        RABBITMQ_USER: connection.user,
        RABBITMQ_PASSWORD: connection.password,
        RABBITMQ_VHOST: vhost,
      },
      createBroker: () =>
        rascal.BrokerAsPromised.create(createLookupRabbitConfig(connection, vhost, undefined, 100)),
    })
    const confirmed = { confirm: true, options: { persistent: true, mandatory: true } }
    broker = await rascal.BrokerAsPromised.create({
      vhosts: {
        [vhost]: {
          connection,
          exchanges: {
            [rabbitExchanges.pipeline]: { type: 'topic', assert: true, options: { durable: true } },
          },
          queues: {
            'ban.lookup-writer.retry': { assert: false },
            'ban.lookup-writer.dead-letter': {
              assert: true,
              options: { durable: true, autoDelete: false },
            },
          },
          subscriptions: {
            quarantine: { queue: 'ban.lookup-writer.dead-letter', ...subscriptionDefaults },
          },
          publications: {
            loopbackRetry: { ...confirmed, queue: 'ban.lookup-writer.retry' },
            ready: {
              ...confirmed,
              exchange: rabbitExchanges.pipeline,
              routingKey: routingKeys.balLookupAccepted,
            },
            admin: {
              ...confirmed,
              exchange: rabbitExchanges.pipeline,
              routingKey: routingKeys.administrativeContextUpdated,
            },
            unroutable: {
              ...confirmed,
              exchange: rabbitExchanges.pipeline,
              routingKey: 'lookup.unroutable.synthetic',
            },
          },
        },
      },
    })
    const quarantine = await broker.subscribe('quarantine')
    quarantine.on('message', (_message, content, ack) => {
      quarantined.push(content)
      ack()
    })
  }, 90_000)
  afterAll(async () => {
    try {
      await broker?.shutdown()
    } finally {
      try {
        await stop?.()
      } finally {
        await resources.cleanup()
      }
    }
  }, 30_000)
  const until = async (condition: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return
      await delay(50)
    }
    throw new Error('Lookup worker did not publish the expected complete version')
  }
  it('publishes the three prepared payloads from bal.ready and acknowledges duplicates idempotently', async () => {
    const message = { ...fixtureBal(), canonicalRank: 1 }
    await registerAccepted(client.db(dbName), message)
    await publishConfirmed(broker, 'ready', message)
    await until(
      async () =>
        (await client.db(dbName).collection(lookupCollections.manifests).countDocuments()) === 1,
    )
    expect(await client.db(dbName).collection(lookupCollections.documents).countDocuments()).toBe(3)
    await registerAccepted(client.db(dbName), message)
    await publishConfirmed(broker, 'ready', message)
    await delay(100)
    expect(await client.db(dbName).collection(lookupCollections.versions).countDocuments()).toBe(1)
  })
  it('replays the administrative callback and republishes every payload from the active BAL', async () => {
    const updated = {
      ...fixtureAdmin,
      revision: 2,
      contentHash: 'b'.repeat(64),
      context: { ...fixtureAdmin.context, population: 84, name: 'Nom admin actualisé' },
    }
    await publishConfirmed(broker, 'admin', updated)
    await until(
      async () =>
        (await client
          .db(dbName)
          .collection(lookupCollections.manifests)
          .countDocuments({ administrativeRevision: 2 })) === 1,
    )
    const manifest = await client.db(dbName).collection(lookupCollections.manifests).findOne({})
    const docs = await client
      .db(dbName)
      .collection(lookupCollections.documents)
      .find({ versionId: manifest?.versionId })
      .toArray()
    expect(docs).toHaveLength(3)
    expect(docs.find((doc) => doc.kind === 'address')?.payload.commune.nom).toBe(
      'Nom admin actualisé',
    )
    expect(docs.find((doc) => doc.kind === 'district')?.payload.population).toBe(84)
    expect(manifest?.generation).toBe(1)
    await publishConfirmed(broker, 'admin', updated)
    await delay(100)
    expect(await client.db(dbName).collection(lookupCollections.manifests).countDocuments()).toBe(1)
    expect(manifest?.sourceId).toBeTruthy()
    expect(docs[0].districtId).toBe(fixtureIds[0])
  })
  it('rejects a real unroutable confirmed publication', async () => {
    await expect(publishConfirmed(broker, 'unroutable', { synthetic: true })).rejects.toThrow()
  })
  it('routes a real TTL retry back to the lookup consumer and quarantines invalid inputs without changing the active version', async () => {
    const bal = { ...fixtureBal(undefined, 'retry-through-real-queue'), canonicalRank: 2 }
    await registerAccepted(client.db(dbName), bal)
    await publishConfirmed(broker, 'loopbackRetry', bal, { 'lookup-attempts': 1 })
    await until(
      async () =>
        (await client
          .db(dbName)
          .collection(lookupCollections.manifests)
          .countDocuments({ generation: 2 })) === 1,
    )
    const before = await client.db(dbName).collection(lookupCollections.manifests).findOne({})
    await publishConfirmed(broker, 'ready', { id: 'invalid-worker-input' })
    await until(async () => quarantined.length === 1)
    expect(quarantined[0]).toMatchObject({
      reason: 'invalid-lookup-input',
      original: { id: 'invalid-worker-input' },
    })
    expect(await client.db(dbName).collection(lookupCollections.manifests).findOne({})).toEqual(
      before,
    )
  })
  it('rejects forged identities, ranks and contents before any reservation or transfer', async () => {
    const db = client.db(dbName)
    const before = await db.collection(lookupCollections.manifests).findOne({})
    const bal = { ...fixtureBal(), canonicalRank: 1 }
    const changed = fixtureBal(bal.rows.map((row) => ({ ...row, numero: 99 })))
    const unknown = fixtureBal(undefined, 'never-accepted')
    const invalid = [
      { ...unknown, canonicalRank: 3 },
      { ...bal, canonicalRank: 42 },
      { ...changed, canonicalRank: 1 },
      { ...bal, meta: { ...bal.meta, idRevision: 'invented' } },
      fixtureBal(),
    ]
    const prior = quarantined.length
    for (const payload of invalid) await publishConfirmed(broker, 'ready', payload)
    await until(async () => quarantined.length === prior + invalid.length)
    for (const message of quarantined.slice(prior)) {
      expect(message).toMatchObject({ reason: 'invalid-lookup-input' })
    }
    expect(await db.collection(lookupCollections.manifests).findOne({})).toEqual(before)
    expect(
      await db.collection<{ _id: string }>(lookupCollections.messages).findOne({ _id: unknown.id }),
    ).toBeNull()
  })
})
