/** Contrat transversal opt-in : merger et projection Lookup réels, acceptation du writer simulée. */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { Db } from 'mongodb'
import rascal from 'rascal'

import {
  type BalMessage,
  type RabbitMqConnectionConfig,
  balEnrichers,
  exchangesConfig,
  publishConfirmed,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq'
import { lookupCollections } from '@ban/shared-lib'

import { acceptedLookupMessage } from '../../apps/ban-core-writer/src/lookup/accepted.js'
import { registerAccepted } from '../../apps/ban-core-writer/src/lookup/admission.js'
import {
  fixtureBal,
  fixtureIds,
  fixtureRow,
} from '../../apps/ban-core-writer/src/lookup/test-support/fixture.js'
import { createLookupTestResources } from '../../apps/ban-core-writer/src/lookup/test-support/test-resources.js'
import { startLookupWriter } from '../../apps/ban-core-writer/src/lookup/worker.js'
import { createMerger } from '../../apps/merger/src/consumer.js'
import { createMongoMergerStore, mergerCollections } from '../../apps/merger/src/mongoStore.js'
import { rabbitmqConfig, subscriptions } from '../../apps/merger/src/rabbitmq.config.js'

const enabled = process.env.RUN_LOOKUP_WORKFLOW_TESTS === '1'
const fixture = (...args: Parameters<typeof fixtureBal>): BalMessage => {
  const { id, rows, meta } = fixtureBal(...args)
  return { id, meta, rows: rows.map((row) => ({ ...row, numero: String(row.numero) })) }
}

type Broker = Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>>

describe('diffusion Lookup après acceptation canonique de la BAL', { skip: !enabled }, () => {
  const resources = createLookupTestResources()
  const ready: BalMessage[] = []
  const quarantined: unknown[] = []
  let db: Db
  let observer: Broker | undefined
  let merger: Broker | undefined
  let stopLookup: (() => Promise<void>) | undefined
  let connection: RabbitMqConnectionConfig
  let vhost: string
  let acknowledged = 0

  const until = async (label: string, condition: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if (await condition()) return
      await delay(50)
    }
    throw new Error(`État attendu du contrat Lookup : ${label}`)
  }

  async function startMerger() {
    const store = createMongoMergerStore(db)
    const active = await rascal.BrokerAsPromised.create({
      vhosts: { [vhost]: { ...rabbitmqConfig.vhosts['/'], connection } },
    })
    merger = active
    active.on('error', () => {})
    const merge = createMerger(store, active)
    const subscription = await active.subscribe(subscriptions.balEnriched)
    subscription.on('error', () => {})
    subscription.on('message', (message, content, ack) =>
      merge(message.fields.routingKey, content, (error, recovery) => {
        ack(error, recovery)
        if (!error) acknowledged++
      }),
    )
  }

  before(
    async () => {
      db = (await resources.mongo()).db(`lookup_workflow_${resources.token}`)
      const rabbit = await resources.rabbit()
      const { vhost: isolatedVhost, ...isolatedConnection } = rabbit
      vhost = isolatedVhost
      connection = isolatedConnection
      stopLookup = await startLookupWriter({
        db,
        env: {
          RABBITMQ_HOST: rabbit.hostname,
          RABBITMQ_PORT: String(rabbit.port),
          RABBITMQ_USER: rabbit.user,
          RABBITMQ_PASSWORD: rabbit.password,
          RABBITMQ_VHOST: rabbit.vhost,
        },
      })
      await startMerger()

      const exchange = rabbitExchanges.pipeline
      const queue = `lookup.ready.${resources.token}`
      const quarantine = `${rabbitQueues.service('merger')}.quarantine.v1`
      const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }
      observer = await rascal.BrokerAsPromised.create({
        vhosts: {
          [vhost]: {
            connection,
            exchanges: { [exchange]: exchangesConfig.pipeline },
            queues: {
              [queue]: { assert: true, options: queueOptions },
              [quarantine]: { assert: false },
            },
            bindings: {
              ready: { source: exchange, destination: queue, bindingKey: routingKeys.balReady },
            },
            subscriptions: {
              ready: { queue, ...subscriptionDefaults },
              quarantine: { queue: quarantine, ...subscriptionDefaults },
            },
            publications: {
              ...Object.fromEntries(
                balEnrichers.map((enricher) => [
                  enricher,
                  { ...confirmed, exchange, routingKey: `bal.enriched.${enricher}` },
                ]),
              ),
              accepted: { ...confirmed, exchange, routingKey: routingKeys.balLookupAccepted },
            },
          },
        },
      })
      observer.on('error', () => {})
      const readySubscription = await observer.subscribe('ready')
      readySubscription.on('error', () => {})
      readySubscription.on('message', (_message, content, ack) => {
        ready.push(typeof content === 'string' ? JSON.parse(content) : content)
        ack()
      })
      const quarantineSubscription = await observer.subscribe('quarantine')
      quarantineSubscription.on('error', () => {})
      quarantineSubscription.on('message', (_message, content, ack) => {
        quarantined.push(typeof content === 'string' ? JSON.parse(content) : content)
        ack()
      })
    },
    { timeout: 90_000 },
  )

  after(
    async () => {
      const stopped = await Promise.allSettled([
        merger?.shutdown(),
        stopLookup?.(),
        observer?.shutdown(),
      ])
      await resources.cleanup()
      const failure = stopped.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    },
    { timeout: 60_000 },
  )

  const publish = (name: string, value: unknown) => {
    assert.ok(observer)
    return publishConfirmed(observer, name, value)
  }
  const deposit = (id: string) =>
    db
      .collection<{ _id: string; status: string; contributions: Record<string, unknown> }>(
        mergerCollections.deposits,
      )
      .findOne({ _id: id })
  const manifests = () =>
    db.collection<{ _id: string; versionId: string; generation: number }>(
      lookupCollections.manifests,
    )
  const documents = () => db.collection(lookupCollections.documents)

  it('acquitte quatre contributions persistées et attend la contribution administrative', async () => {
    const input = fixture()
    for (const enricher of balEnrichers.filter((name) => name !== 'ban-district-admin')) {
      await publish(enricher, input)
    }
    await until('quatre contributions acquittées', () => acknowledged === 4)
    const receipt = await deposit(input.id)
    assert.equal(receipt?.status, 'pending')
    assert.deepEqual(
      balEnrichers.filter((name) => !receipt?.contributions[name]),
      ['ban-district-admin'],
    )
    assert.equal(Object.keys(receipt?.contributions ?? {}).length, 4)
    assert.equal(ready.length, 0)
    assert.equal(await manifests().countDocuments(), 0)
  })

  it('reprend la fusion, puis attend une acceptation explicite avant de projeter', async () => {
    await merger?.shutdown()
    merger = undefined
    await startMerger()
    const input = fixture()
    await publish('ban-district-admin', input)
    await until(
      'publication et cinquième acquittement',
      () => ready.length === 1 && acknowledged === 5,
    )
    const receipt = await deposit(input.id)
    assert.equal(receipt?.status, 'published')
    assert.deepEqual(Object.keys(receipt?.contributions ?? {}).sort(), [...balEnrichers].sort())
    assert.deepEqual(ready[0], input)
    assert.equal(await manifests().countDocuments(), 0)
    assert.equal(await documents().countDocuments(), 0)

    // La persistance métier du writer est qualifiée dans la recette de pile dédiée.
    const accepted = acceptedLookupMessage(ready[0], '1')
    assert.ok(accepted)
    assert.deepEqual(accepted.enrichment.completed, [...balEnrichers])
    await registerAccepted(db, accepted)
    await publish('accepted', accepted)
    await until('premier manifeste Lookup', async () => (await manifests().countDocuments()) === 1)
    assert.equal(await manifests().countDocuments({ _id: fixtureIds[0] }), 1)
    assert.equal(await documents().countDocuments(), 3)
  })

  it('déduplique les rejeux et isole une contribution issue d’une autre source', async () => {
    const input = fixture()
    for (const enricher of balEnrichers) await publish(enricher, input)
    await until('cinq rejeux acquittés', () => acknowledged === 10)
    assert.equal(ready.length, 1)
    assert.equal(await manifests().countDocuments(), 1)
    const conflicting = fixture([fixtureRow({ numero: '13' })])
    await publish('postal-code', conflicting)
    await until('quarantaine du conflit', () => quarantined.length === 1 && acknowledged === 11)
    assert.deepEqual(quarantined[0], conflicting)
    assert.equal(ready.length, 1)
    assert.equal(await documents().countDocuments(), 3)
  })

  it('canonicalise et conserve les deux positions avec un contexte unique ou répété', async () => {
    const district = '000000ab-0000-4000-8000-000000000001'
    const toponym = '000000ab-0000-4000-8000-000000000002'
    const address = '000000ab-0000-4000-8000-000000000003'
    const original = fixtureRow()
    const context = { ...original.ban_enrich_administrative_context, districtId: district }
    const source = fixture(
      [
        fixtureRow({
          id_ban_commune: district.toUpperCase(),
          id_ban_toponyme: toponym.toUpperCase(),
          id_ban_adresse: address.toUpperCase(),
          ban_enrich_administrative_context: context,
        }),
        fixtureRow({
          __balRowIndex: 1,
          id_ban_commune: district,
          id_ban_toponyme: toponym,
          id_ban_adresse: address,
          long: 3.001,
          ban_enrich_administrative_context: context,
        }),
      ],
      'synthetic-mixed-case',
    )
    for (const enricher of balEnrichers) await publish(enricher, source)
    await until('seconde BAL prête', () => ready.length === 2 && acknowledged === 16)
    assert.equal(ready[1].rows[0].id_ban_adresse, address.toUpperCase())
    assert.equal(await manifests().countDocuments({ _id: district }), 0)

    // Le merger choisit le format. Vérifier aussi l'autre avec un dépôt distinct.
    const received = ready[1]
    const alternate = structuredClone(received)
    alternate.id = 'synthetic-alternate-context'
    const compact = received.rows[1].ban_enrich_administrative_context === undefined
    if (compact) alternate.rows[1].ban_enrich_administrative_context = context
    else delete alternate.rows[1].ban_enrich_administrative_context

    const formats = compact ? [received, alternate] : [alternate, received]
    for (const [index, message] of formats.entries()) {
      const expected = [context, index === 0 ? undefined : context]
      assert.deepEqual(
        message.rows.map((row) => row.ban_enrich_administrative_context),
        expected,
      )
      const rank = index + 2
      const accepted = acceptedLookupMessage(message, String(rank))
      assert.ok(accepted)
      assert.deepEqual(
        accepted.rows.map((row) => row.ban_enrich_administrative_context),
        expected,
      )
      await registerAccepted(db, accepted)
      assert.deepEqual(
        accepted.rows.map((row) => row.id_ban_adresse),
        [address, address],
      )
      await publish('accepted', accepted)
      const filter = { _id: district, generation: rank }
      await until(
        'manifeste du dépôt accepté',
        async () => (await manifests().countDocuments(filter)) === 1,
      )
      const manifest = await manifests().findOne(filter)
      assert.ok(manifest)
      const projected = await documents().find({ versionId: manifest.versionId }).toArray()
      assert.equal(projected.length, 3)
      const numero = projected.find((doc) => doc.kind === 'address')
      assert.equal(numero?.banId, address)
      assert.equal(numero?.payload.positions.length, 2)
      assert.equal(projected.find((doc) => doc.kind === 'district')?.payload.nbNumeros, 1)
    }
    assert.equal(source.rows[0].id_ban_adresse, address.toUpperCase())
  })
})
