/** Explicit transverse integration: real orchestrator/merger/lookup workers and confirmations.
 * Enricher contributions are synthetic here; the API pipeline additionally exercises B2/C2/D2.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { MongoClient } from 'mongodb'
import rascal from 'rascal'

import { createLookupTestResources } from '../../apps/ban-core-writer/src/lookup/test-resources.js'
import { startLookupWriter } from '../../apps/ban-core-writer/src/lookup/worker.js'
import { readEnrichmentStatus } from '../../apps/merger/src/diagnostic.js'
import { startMerger } from '../../apps/merger/src/index.js'
import { message } from '../../apps/merger/src/merge.fixture.js'
import { prepareEnrichmentRequest } from '../../apps/orchestrator/src/orchestrate.js'
import {
  publishConfirmed,
  rabbitExchanges,
  subscriptionDefaults,
} from '../../packages/rabbitmq/src/pipeline.js'
import {
  lookupCollections,
  requiredEnrichers,
  sourceHash,
} from '../../packages/shared-lib/src/index.js'

const enabled = process.env.RUN_LOOKUP_WORKFLOW_TESTS === '1'
describe('durable required-enrichment workflow on disposable services', { skip: !enabled }, () => {
  const resources = createLookupTestResources(),
    ready: unknown[] = [],
    quarantined: unknown[] = []
  let client: MongoClient, broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>>
  let stopMerger: (() => Promise<void>) | undefined, stopLookup: (() => Promise<void>) | undefined
  let env: Record<string, string>,
    handled = 0
  const dbName = `lookup_workflow_${resources.token}`
  const input = () =>
    message({
      long: 3,
      lat: 46.5,
      position: 'entrée',
      date_der_maj: '2026-01-02',
      commune_nom: 'Commune fictive',
    })
  const until = async (condition: () => Promise<boolean>) => {
    for (let i = 0; i < 120; i++) {
      if (await condition()) return
      await delay(50)
    }
    throw new Error('Expected durable workflow state not observed')
  }
  before(
    async () => {
      client = await resources.mongo()
      const { vhost, ...connection } = await resources.rabbit()
      env = {
        RABBITMQ_HOST: connection.hostname,
        RABBITMQ_PORT: String(connection.port),
        RABBITMQ_USER: connection.user,
        RABBITMQ_PASSWORD: connection.password,
        RABBITMQ_VHOST: vhost,
      }
      stopLookup = await startLookupWriter({ db: client.db(dbName), env })
      stopMerger = await startMerger({ db: client.db(dbName), env })
      const queue = `lookup.ready.${resources.token}`,
        confirmed = { confirm: true, options: { persistent: true, mandatory: true } }
      broker = await rascal.BrokerAsPromised.create({
        vhosts: {
          [vhost]: {
            connection,
            exchanges: {
              [rabbitExchanges.pipeline]: {
                type: 'topic',
                assert: true,
                options: { durable: true },
              },
            },
            queues: {
              [queue]: { assert: true, options: { durable: true, autoDelete: false } },
              'ban.merger.dead-letter': { assert: false },
            },
            bindings: {
              ready: {
                source: rabbitExchanges.pipeline,
                destination: queue,
                bindingKey: 'bal.ready',
              },
            },
            subscriptions: {
              ready: { queue, ...subscriptionDefaults },
              quarantine: { queue: 'ban.merger.dead-letter', ...subscriptionDefaults },
            },
            publications: Object.fromEntries(
              requiredEnrichers.map((service) => [
                service,
                {
                  ...confirmed,
                  exchange: rabbitExchanges.pipeline,
                  routingKey: `bal.enriched.${service}`,
                },
              ]),
            ),
          },
        },
      })
      const subscription = await broker.subscribe('ready')
      subscription.on('message', (_message, content, ack) => {
        ready.push(typeof content === 'string' ? JSON.parse(content) : content)
        handled++
        ack()
      })
      const quarantine = await broker.subscribe('quarantine')
      quarantine.on('message', (_message, content, ack) => {
        quarantined.push(typeof content === 'string' ? JSON.parse(content) : content)
        ack()
      })
    },
    { timeout: 30_000 },
  )
  after(
    async () => {
      const stopped = await Promise.allSettled([stopMerger?.(), stopLookup?.(), broker?.shutdown()])
      await resources.cleanup()
      const failure = stopped.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    },
    { timeout: 30_000 },
  )
  it('persists four contributions before ACK and reports the fifth as missing without publishing', async () => {
    for (const service of requiredEnrichers.filter((name) => name !== 'ban-district-admin'))
      await publishConfirmed(broker, service, input())
    await until(
      async () =>
        (await client.db(dbName).collection('enrichmentCompletions').countDocuments()) === 4,
    )
    const status = await readEnrichmentStatus(client.db(dbName), input().id)
    assert.equal(status.status, 'pending')
    assert.deepEqual(status.missing, ['ban-district-admin'])
    assert.equal(status.readyPublished, false)
    assert.equal(ready.length, 0)
    assert.equal(
      await client.db(dbName).collection(lookupCollections.manifests).countDocuments(),
      0,
    )
  })
  it('restarts the merger, joins its persisted contributions and publishes one complete lookup version', async () => {
    await stopMerger?.()
    stopMerger = await startMerger({ db: client.db(dbName), env })
    await publishConfirmed(broker, 'ban-district-admin', input())
    await until(
      async () =>
        (await client.db(dbName).collection(lookupCollections.manifests).countDocuments()) === 1 &&
        handled === 1,
    )
    const status = await readEnrichmentStatus(client.db(dbName), input().id)
    assert.deepEqual(status.missing, [])
    assert.equal(status.readyPublished, true)
    assert.equal(
      await client.db(dbName).collection(lookupCollections.documents).countDocuments(),
      3,
    )
    assert.deepEqual((ready[0] as { enrichment: { completed: string[] } }).enrichment.completed, [
      ...requiredEnrichers,
    ])
  })
  it('keeps processing replays idempotent and isolates a different source under the same processing id', async () => {
    for (const service of requiredEnrichers) await publishConfirmed(broker, service, input())
    await delay(100)
    assert.equal(ready.length, 1)
    assert.equal(
      await client.db(dbName).collection(lookupCollections.manifests).countDocuments(),
      1,
    )
    const bad = input()
    bad.rows[0].numero = 13
    bad.meta.enrichmentSourceHash = sourceHash(bad.id, bad.rows)
    await publishConfirmed(broker, 'postal-code', bad)
    await until(async () => quarantined.length === 1)
    assert.equal(ready.length, 1)
    assert.equal(
      await client.db(dbName).collection(lookupCollections.documents).countDocuments(),
      3,
    )
  })
  it('canonicalizes mixed-case UUID positions before fanout and prepares exactly one object per UUID', async () => {
    const source = input()
    source.id = 'synthetic-mixed-case'
    const [row] = source.rows
    const district = '000000ab-0000-4000-8000-000000000001'
    const top = '000000ab-0000-4000-8000-000000000002'
    const address = '000000ab-0000-4000-8000-000000000003'
    const admin = row.ban_enrich_administrative_context as Record<string, unknown>
    source.rows = [
      {
        ...row,
        id_ban_commune: district.toUpperCase(),
        id_ban_toponyme: top.toUpperCase(),
        id_ban_adresse: address.toUpperCase(),
        ban_enrich_administrative_context: { ...admin, districtId: district },
      },
      {
        ...row,
        __balRowIndex: 1,
        id_ban_commune: district,
        id_ban_toponyme: top,
        id_ban_adresse: address,
        long: 3.001,
        ban_enrich_administrative_context: { ...admin, districtId: district },
      },
    ]
    const request = prepareEnrichmentRequest(source)
    for (const service of requiredEnrichers) await publishConfirmed(broker, service, request)
    await until(
      async () =>
        (await client
          .db(dbName)
          .collection(lookupCollections.manifests)
          .countDocuments({ _id: district })) === 1,
    )
    const manifest = await client
      .db(dbName)
      .collection(lookupCollections.manifests)
      .findOne({ _id: district })
    const documents = await client
      .db(dbName)
      .collection(lookupCollections.documents)
      .find({ versionId: manifest?.versionId })
      .toArray()
    assert.equal(documents.length, 3)
    const numero = documents.find((doc) => doc.kind === 'address')
    assert.equal(numero?.banId, address)
    assert.equal(numero?.payload.positions.length, 2)
    assert.equal(documents.find((doc) => doc.kind === 'district')?.payload.nbNumeros, 1)
    assert.equal(source.rows[0].id_ban_adresse, address.toUpperCase())
  })
})
