/** Transverse opt-in proof of real Mongo CAS, recovery and immutable publication. */
import type { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeAdministrativeContext } from '../administrative-context.js'
import { catchUpDistrict } from './catchup.js'
import {
  createMongoLookupStore,
  lookupStorageCollections as lookupCollections,
} from './mongo-store.js'
import { createLookupPublisher } from './publisher.js'
import { createRefreshQueue } from './refresh.js'
import { fixtureAdmin, fixtureBal, fixtureIds, fixtureRow } from './test-support/fixture.js'
import { createLookupTestResources } from './test-support/test-resources.js'

const enabled = process.env.RUN_LOOKUP_MONGO_TESTS === '1'
describe.skipIf(!enabled)('Mongo lookup publication on a disposable standalone instance', () => {
  const resources = createLookupTestResources()
  let client: MongoClient
  let sequence = 0
  const setup = async (options: Parameters<typeof createMongoLookupStore>[1] = {}) => {
    const name = `lookup_${resources.token}_${++sequence}`
    if (!name.startsWith(`lookup_${resources.token}_`))
      throw new Error('Invalid dedicated lookup database')
    const db = client.db(name),
      store = createMongoLookupStore(db, options)
    await store.initialize()
    return { db, store, publisher: createLookupPublisher(store) }
  }
  beforeAll(async () => {
    client = await resources.mongo()
  }, 30_000)
  afterAll(() => resources.cleanup(), 30_000)
  const districtB = '00000000-0000-4000-8000-000000000101'
  const destination = (extra: Record<string, unknown> = {}) =>
    fixtureRow({
      id_ban_commune: districtB,
      id_ban_toponyme: '00000000-0000-4000-8000-000000000102',
      commune_insee: '96002',
      ban_enrich_administrative_context: {
        ...fixtureAdmin,
        districtId: districtB,
        sourceCog: '96002',
        context: { ...fixtureAdmin.context, code: '96002' },
      },
      ban_enrich_legacy_deprecated_id_district: '96002',
      ban_enrich_legacy_deprecated_id_toponym: '96002_b002',
      ban_enrich_legacy_deprecated_id_address: '96002_b002_00012',
      ...extra,
    })
  it('repairs a destination-only transfer after a crash and preserves adjacent aliases and aggregates', async () => {
    const { db, publisher, store } = await setup()
    const origin = {
      ...fixtureBal(
        [
          fixtureRow(),
          fixtureRow({
            __balRowIndex: 1,
            id_ban_adresse: fixtureIds[3],
            numero: 13,
            ban_enrich_legacy_deprecated_id_address: '96001_a001_00013',
          }),
          fixtureRow({
            __balRowIndex: 2,
            numero: 99999,
            id_ban_toponyme: fixtureIds[4],
            ban_enrich_legacy_deprecated_id_toponym: '96001_c003',
          }),
        ],
        'source',
      ),
      canonicalRank: 1,
    }
    const move = { ...fixtureBal([destination()], 'move'), canonicalRank: 2 }
    const active = async (districtId: string) => {
      const current = await store.manifest(districtId)
      const documents = await db
        .collection(lookupCollections.documents)
        .find({ versionId: current?.versionId })
        .toArray()
      const aliases = await db
        .collection(lookupCollections.aliases)
        .distinct('alias', { versionId: current?.versionId })
      return { current, documents, aliases }
    }
    await publisher.publishBal(origin)
    const previous = await store.manifest(fixtureIds[0])
    const finish = store.finish
    store.finish = async () => {
      throw new Error('Interruption after destination switch')
    }
    await expect(publisher.publishBal(move)).rejects.toThrow(
      'Interruption after destination switch',
    )
    expect(await store.manifest(fixtureIds[0])).toEqual(previous)
    expect((await active(districtB)).aliases).toContain(fixtureIds[2])
    store.finish = finish
    const restarted = createLookupPublisher(createMongoLookupStore(db))
    expect(await restarted.publishBal(move)).toBe('duplicate')
    const checkOrigin = async () => {
      const { aliases, documents, current } = await active(fixtureIds[0])
      expect(current?.generation).toBe(1)
      expect(aliases).toEqual(
        expect.arrayContaining([
          fixtureIds[1],
          fixtureIds[3],
          fixtureIds[4],
          '96001_a001_00013',
          '96001_c003',
        ]),
      )
      expect(aliases).not.toContain(fixtureIds[2])
      expect(aliases).not.toContain('96001_a001_00012')
      expect(documents.find((d) => d.kind === 'district')?.payload.nbNumeros).toBe(1)
      expect(documents.find((d) => d.banId === fixtureIds[1])?.payload.numeros).toMatchObject([
        { banId: fixtureIds[3] },
      ])
    }
    await checkOrigin()
    await restarted.refreshContext({ ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) })
    await restarted.publishBal(origin)
    await restarted.cleanup(fixtureIds[0])
    await checkOrigin()
    await restarted.publishBal({ ...fixtureBal(origin.rows, 'return'), canonicalRank: 3 })
    await restarted.publishBal(move)
    expect((await active(fixtureIds[0])).aliases).toContain(fixtureIds[2])
    const former = await active(districtB)
    expect(former.aliases).not.toContain(fixtureIds[2])
    expect(former.documents.find((d) => d.kind === 'district')?.payload.nbNumeros).toBe(0)
    expect(former.documents.find((d) => d.kind === 'toponym')?.payload.numeros).toEqual([])
  })
  it('fences a late address and toponym even after the destination is replaced and cleaned', async () => {
    const { db, store, publisher } = await setup()
    const moved = destination({ id_ban_toponyme: fixtureIds[1] })
    await publisher.publishBal({ ...fixtureBal([moved], 'moved'), canonicalRank: 2 })
    await publisher.publishBal({
      ...fixtureBal([destination({ id_ban_adresse: fixtureIds[4] })], 'replaced'),
      canonicalRank: 3,
    })
    await publisher.cleanup(districtB)
    await publisher.publishBal({ ...fixtureBal([fixtureRow()], 'old'), canonicalRank: 1 })
    const versionId = (await store.manifest(fixtureIds[0]))?.versionId
    const rows = await db.collection(lookupCollections.documents).find({ versionId }).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].payload).toMatchObject({ type: 'commune', nbNumeros: 0, nbVoies: 0, voies: [] })
  })
  it('does not infer a transfer from an unranked delivery or a shared legacy alias', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal({ ...fixtureBal(), canonicalRank: 1 })
    const previous = await store.manifest(fixtureIds[0])
    await publisher.publishBal(fixtureBal([destination()], 'unranked'))
    expect(await store.manifest(fixtureIds[0])).toEqual(previous)
    await publisher.publishBal({
      ...fixtureBal(
        [
          destination({
            id_ban_adresse: fixtureIds[3],
            ban_enrich_legacy_deprecated_id_address: '96001_a001_00012',
          }),
        ],
        'collision',
      ),
      canonicalRank: 2,
    })
    expect(await store.manifest(fixtureIds[0])).toEqual(previous)
    expect(
      await db.collection(lookupCollections.aliases).countDocuments({ alias: '96001_a001_00012' }),
    ).toBe(2)
    await expect(
      publisher.publishBal({
        ...fixtureBal([fixtureRow(), destination({ __balRowIndex: 1 })], 'conflict'),
        canonicalRank: 3,
      }),
    ).rejects.toThrow('Ambiguous canonical ownership')
  })
  it('prevents a prepared refresh from restoring an address retired while it was waiting', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal({ ...fixtureBal(), canonicalRank: 1 })
    const publish = store.publish
    let first = true
    store.publish = async (version, expected) => {
      if (first && version.administrativeRevision === 2) {
        first = false
        await publisher.publishBal({
          ...fixtureBal([destination()], 'during-refresh'),
          canonicalRank: 2,
        })
      }
      return publish(version, expected)
    }
    const next = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    await publisher.refreshContext(next)
    const current = await store.manifest(fixtureIds[0])
    expect(current).toMatchObject({ generation: 1, administrativeRevision: 2, withdrawnCount: 1 })
    expect(
      await db.collection(lookupCollections.aliases).countDocuments({
        versionId: current?.versionId,
        alias: fixtureIds[2],
      }),
    ).toBe(0)
  })
  it('keeps canonical order when publications arrive out of order', async () => {
    const { publisher, store } = await setup()
    const newer = { ...fixtureBal([fixtureRow({ numero: 13 })], 'newer'), canonicalRank: 42 }
    const older = { ...fixtureBal([fixtureRow()], 'older'), canonicalRank: 41 }
    expect(await publisher.publishBal(newer)).toBe('published')
    expect(await publisher.publishBal(older)).toBe('superseded')
    expect(await publisher.publishBal(newer)).toBe('duplicate')
    await expect(publisher.publishBal({ ...newer, canonicalRank: 43 })).rejects.toThrow(
      'different payload or rank',
    )
    expect((await store.manifest(fixtureIds[0]))?.generation).toBe(42)
  })
  it('reserves one generation across simultaneous deliveries and publishes only a complete version', async () => {
    const { db, publisher } = await setup(),
      bal = fixtureBal()
    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, () => publisher.publishBal(bal)),
    )
    expect(
      outcomes.some((result) => result.status === 'fulfilled' && result.value === 'published'),
    ).toBe(true)
    expect(await publisher.publishBal(bal)).toBe('duplicate')
    expect(await db.collection(lookupCollections.requests).countDocuments()).toBe(1)
    expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(3)
    expect(await db.collection(lookupCollections.aliases).countDocuments()).toBe(6)
    expect((await db.collection(lookupCollections.counters).findOne({}))?.value).toBe(1)
  })
  it('recovers the pending generation after a crash before the request assignment without promoting the old BAL', async () => {
    let crash = true
    const { db, publisher } = await setup({
      afterReservation: async (id) => {
        if (id === 'old' && crash) {
          crash = false
          throw new Error('synthetic process interruption')
        }
      },
    })
    const old = fixtureBal([fixtureRow()], 'old'),
      newer = fixtureBal([fixtureRow({ numero: 13 })], 'newer')
    await expect(publisher.publishBal(old)).rejects.toThrow('synthetic process interruption')
    expect(await publisher.publishBal(newer)).toBe('published')
    expect(await publisher.publishBal(old)).toBe('superseded')
    const requests = await db.collection(lookupCollections.requests).find({}).toArray()
    expect(requests.find((request) => request.balId === 'old')?.generation).toBe(1)
    expect(requests.find((request) => request.balId === 'newer')?.generation).toBe(2)
    expect((await db.collection(lookupCollections.manifests).findOne({}))?.generation).toBe(2)
  })
  it('keeps the previous pointer through partial writes and retries with immutable deterministic payloads', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal(fixtureBal())
    const previous = await store.manifest(fixtureIds[0]),
      write = store.write.bind(store)
    let fail = true
    store.write = async (...args) => {
      await write(...args)
      if (fail) {
        fail = false
        throw new Error('synthetic failure after write')
      }
    }
    const next = fixtureBal([fixtureRow({ numero: 13 })], 'next')
    await expect(publisher.publishBal(next)).rejects.toThrow('synthetic failure after write')
    expect(await store.manifest(fixtureIds[0])).toEqual(previous)
    expect(await publisher.publishBal(next)).toBe('published')
    expect((await store.manifest(fixtureIds[0]))?.generation).toBe(2)
    expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(6)
  })
  it('repairs prepared status after a pointer switch whose final bookkeeping failed', async () => {
    const { db, store, publisher } = await setup(),
      finish = store.finish.bind(store)
    let fail = true
    store.finish = async (...args) => {
      if (fail) {
        fail = false
        throw new Error('synthetic interruption after pointer')
      }
      return finish(...args)
    }
    await expect(publisher.publishBal(fixtureBal())).rejects.toThrow(
      'synthetic interruption after pointer',
    )
    expect((await db.collection(lookupCollections.versions).findOne({}))?.status).toBe('prepared')
    expect(await publisher.publishBal(fixtureBal())).toBe('duplicate')
    expect((await db.collection(lookupCollections.versions).findOne({}))?.status).toBe('published')
  })
  it('retains the active administrative floor when its source cache lags', async () => {
    const { store, publisher, db } = await setup()
    const updated = {
      ...fixtureAdmin,
      revision: 2,
      contentHash: 'b'.repeat(64),
      context: { ...fixtureAdmin.context, population: 84 },
    }
    await publisher.publishBal(
      fixtureBal([fixtureRow({ ban_enrich_administrative_context: updated })], 'source-rev2'),
    )
    await publisher.publishBal(fixtureBal([fixtureRow()], 'source-rev1'))
    const active = await store.manifest(fixtureIds[0])
    expect(active).toMatchObject({ generation: 2, administrativeRevision: 2 })
    const district = await db
      .collection(lookupCollections.documents)
      .findOne({ versionId: active?.versionId, kind: 'district' })
    expect(district?.payload.population).toBe(84)
  })
  it('recovers an acknowledged cache revision after restart without losing a newer update', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal(fixtureBal())
    const next = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    const last = { ...fixtureAdmin, revision: 3, contentHash: 'c'.repeat(64) }
    const events: string[] = []
    const refresh = createRefreshQueue(
      db,
      async (context) => {
        await publisher.refreshContext(context)
        if (context.revision === 2) await storeAdministrativeContext(refresh.cache, last)
      },
      (event) => events.push(event),
    )
    await storeAdministrativeContext(refresh.cache, next)
    const initial = new Date(Date.now() + 301_000)
    await refresh.sweep()
    expect((await store.manifest(next.districtId))?.administrativeRevision).toBe(1)
    // Une révision concurrente ne doit pas voir son échéance effacée par la précédente.
    await refresh.refresh(next)
    expect((await refresh.cache.findOne({ _id: next.districtId }))?.lookupRefresh?.attempts).toBe(0)
    const restart = createRefreshQueue(db, publisher.refreshContext, (event) => events.push(event))
    await Promise.all([restart.sweep(initial), refresh.sweep(initial)])
    expect((await store.manifest(next.districtId))?.administrativeRevision).toBe(3)
    expect((await restart.cache.findOne({ _id: next.districtId }))?.lookupRefresh).toBeUndefined()
    expect(events).toEqual([])
  })
  it('bounds recovery failures and waits for a new BAL after a COG change', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal(fixtureBal())
    const before = await store.manifest(fixtureAdmin.districtId)
    const events: string[] = []
    const unavailable = createRefreshQueue(
      db,
      async () => {
        throw new Error('offline')
      },
      (event) => events.push(event),
    )
    await storeAdministrativeContext(unavailable.cache, {
      ...fixtureAdmin,
      revision: 2,
      contentHash: 'b'.repeat(64),
    })
    for (let i = 1; i <= 5; i++) await unavailable.sweep(new Date(Date.now() + i * 301_000))
    expect(events).toEqual([...Array(3).fill('lookup-refresh-deferred'), 'lookup-refresh-blocked'])
    const changed = {
      ...fixtureAdmin,
      revision: 3,
      contentHash: 'c'.repeat(64),
      sourceCog: '96099',
      context: { ...fixtureAdmin.context, code: '96099' },
    }
    const queue = createRefreshQueue(db, publisher.refreshContext, (event) => events.push(event))
    await storeAdministrativeContext(queue.cache, changed)
    await queue.sweep(new Date(Date.now() + 301_000))
    await queue.sweep(new Date(Date.now() + 602_000))
    expect(events.slice(4)).toEqual(['lookup-new-bal-required'])
    expect(await store.manifest(changed.districtId)).toEqual(before)
    expect((await queue.cache.findOne({ _id: changed.districtId }))?.lookupRefresh?.attempts).toBe(
      4,
    )
    await publisher.publishBal(
      fixtureBal(
        [
          fixtureRow({
            commune_insee: changed.sourceCog,
            ban_enrich_administrative_context: changed,
          }),
        ],
        'new-cog',
      ),
    )
    const active = await store.manifest(changed.districtId)
    expect(active?.administrativeRevision).toBe(3)
    await queue.clearPublished(changed.districtId, changed.revision)
    expect((await queue.cache.findOne({ _id: changed.districtId }))?.lookupRefresh).toBeUndefined()
  })
  it('catches up from the cache without a new BAL, a second switch or an alias revival', async () => {
    const { store, publisher, db } = await setup()
    const district = fixtureIds[0]
    await publisher.publishBal({ ...fixtureBal(), canonicalRank: 1 })
    await publisher.publishBal({ ...fixtureBal([destination()], 'move'), canonicalRank: 2 })
    const before = await store.manifest(district)
    const next = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    await db.collection<{ _id: string }>('administrativeContexts').insertOne({
      _id: district,
      ...next,
    })
    expect(await catchUpDistrict(db, district, false)).toEqual({
      state: 'pending',
      activeRevision: 1,
      cachedRevision: 2,
    })
    expect(await store.manifest(district)).toEqual(before)
    expect(await catchUpDistrict(db, district, true)).toEqual({
      state: 'caught-up',
      activeRevision: 2,
      cachedRevision: 2,
    })
    const after = await store.manifest(district)
    expect(after).toMatchObject({
      generation: 1,
      sourceId: before?.sourceId,
      administrativeRevision: 2,
      withdrawnCount: 1,
    })
    expect(
      await db.collection(lookupCollections.aliases).countDocuments({
        versionId: after?.versionId,
        alias: { $in: [fixtureIds[2], '96001_a001_00012'] },
      }),
    ).toBe(0)
    expect((await catchUpDistrict(db, district, true)).state).toBe('current')
    expect(await store.manifest(district)).toEqual(after)
  })
  it('refuses missing, inconsistent or conflicting catch-up data without changing any manifest', async () => {
    const { store, publisher, db } = await setup()
    const district = fixtureIds[0]
    const apply = () => catchUpDistrict(db, district, true)
    await expect(apply()).rejects.toThrow('Missing active publication')
    await publisher.publishBal(fixtureBal())
    const before = await store.manifest(district)
    await expect(apply()).rejects.toThrow('Missing administrative cache')
    const cache = db.collection<{ _id: string; current: typeof fixtureAdmin }>(
      'administrativeContexts',
    )
    await cache.insertOne({ _id: district, current: { ...fixtureAdmin, districtId: districtB } })
    await expect(apply()).rejects.toThrow('Inconsistent administrative context district')
    await cache.updateOne(
      { _id: district },
      { $set: { current: { ...fixtureAdmin, contentHash: 'b'.repeat(64) } } },
    )
    await expect(apply()).rejects.toThrow('Conflicting administrative revision')
    expect(await store.manifest(district)).toEqual(before)
    expect(await store.manifest(districtB)).toBeNull()
  })
  it('rebuilds the same BAL generation if an administrative refresh wins immediately before its CAS', async () => {
    const { store, publisher, db } = await setup()
    await publisher.publishBal(fixtureBal())
    const publish = store.publish.bind(store),
      updated = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    let race = true
    store.publish = async (version, expected) => {
      if (race && version.generation === 2) {
        race = false
        await db
          .collection<{ _id: string }>('administrativeContexts')
          .insertOne({ _id: fixtureIds[0], ...updated })
        await publisher.refreshContext(updated)
      }
      return publish(version, expected)
    }
    expect(await publisher.publishBal(fixtureBal([fixtureRow({ numero: 13 })], 'next'))).toBe(
      'published',
    )
    expect(await store.manifest(fixtureIds[0])).toMatchObject({
      generation: 2,
      administrativeRevision: 2,
    })
  })
  it('refuses oversized complete lookup payloads before changing the active pointer', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal(fixtureBal())
    const before = await store.manifest(fixtureIds[0])
    const limited = createLookupPublisher(createMongoLookupStore(db, { bsonLimit: 32 * 1024 }))
    const rows = Array.from({ length: 200 }, (_, i) =>
      fixtureRow({
        __balRowIndex: i,
        numero: i,
        id_ban_adresse: `00000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
        ban_enrich_legacy_deprecated_id_address: `96001_a001_${String(i).padStart(5, '0')}`,
      }),
    )
    await expect(limited.publishBal(fixtureBal(rows, 'oversized'))).rejects.toThrow(
      'BSON size limit',
    )
    expect(await store.manifest(fixtureIds[0])).toEqual(before)
  })
  it.each(['documents-deleted', 'aliases-deleted', 'sources-deleted', 'request-flag-updated'])(
    'resumes cleanup after %s without deleting active data or recounting tombstones',
    async (step) => {
      let fail = true
      const { db, store, publisher } = await setup({
        afterCleanupStep: async (current) => {
          if (current === step && fail) {
            fail = false
            throw new Error('synthetic cleanup interruption')
          }
        },
      })
      await publisher.publishBal(fixtureBal())
      const old = await store.manifest(fixtureIds[0])
      await publisher.publishBal(fixtureBal([fixtureRow({ numero: 13 })], 'newer'))
      await expect(store.cleanup(fixtureIds[0])).rejects.toThrow('synthetic cleanup interruption')
      expect(await store.cleanup(fixtureIds[0])).toBe(1)
      expect(await store.cleanup(fixtureIds[0])).toBe(0)
      expect(
        await db
          .collection(lookupCollections.documents)
          .countDocuments({ versionId: old?.versionId }),
      ).toBe(0)
      expect(
        await db
          .collection(lookupCollections.aliases)
          .countDocuments({ versionId: old?.versionId }),
      ).toBe(0)
      expect(
        await db.collection(lookupCollections.sources).countDocuments({ sourceId: old?.sourceId }),
      ).toBe(0)
      expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(3)
      await publisher.publishBal(fixtureBal())
      expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(3)
    },
  )
  it('sweeps late immutable upserts and orphaned old source requests after publication has moved on', async () => {
    const { db, store, publisher } = await setup()
    await publisher.publishBal(fixtureBal())
    const old = await store.manifest(fixtureIds[0])
    const document = await db
      .collection(lookupCollections.documents)
      .findOne({ versionId: old?.versionId })
    const source = await db
      .collection(lookupCollections.sources)
      .findOne({ sourceId: old?.sourceId })
    await publisher.publishBal(fixtureBal([fixtureRow({ numero: 13 })], 'newer'))
    await store.cleanup(fixtureIds[0])
    if (!document || !source) throw new Error('Missing synthetic obsolete records')
    await db.collection(lookupCollections.documents).insertOne(document)
    await db.collection(lookupCollections.sources).insertOne(source)
    expect(await store.cleanup(fixtureIds[0])).toBe(0)
    expect(
      await db
        .collection(lookupCollections.documents)
        .countDocuments({ versionId: old?.versionId }),
    ).toBe(0)
    expect(
      await db.collection(lookupCollections.sources).countDocuments({ sourceId: old?.sourceId }),
    ).toBe(0)
  })
  it('preserves active preparation leases, retires expired obsolete leases and prevents the old owner from publishing', async () => {
    let instant = new Date('2026-01-04T00:00:00Z')
    const { db, store, publisher } = await setup({ now: () => instant, leaseMs: 1000 })
    const write = store.write.bind(store)
    let release = () => {},
      started = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    store.write = async (...args) => {
      started()
      await gate
      return write(...args)
    }
    const oldTask = publisher.publishBal(fixtureBal([fixtureRow()], 'delayed-old'))
    await waiting
    const otherStore = createMongoLookupStore(db, { now: () => instant, leaseMs: 1000 })
    const next = createLookupPublisher(otherStore)
    await next.publishBal(fixtureBal([fixtureRow({ numero: 13 })], 'newer-after-old-claim'))
    expect(await otherStore.cleanup(fixtureIds[0])).toBe(0)
    expect(
      await db.collection(lookupCollections.versions).countDocuments({ status: 'preparing' }),
    ).toBe(1)
    instant = new Date(instant.getTime() + 1001)
    expect(await otherStore.cleanup(fixtureIds[0])).toBe(1)
    const rejection = expect(oldTask).rejects.toThrow('already in progress')
    release()
    await rejection
    expect((await otherStore.manifest(fixtureIds[0]))?.generation).toBe(2)
    expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(3)
  })
  it('eventually purges a delayed obsolete source even when no version was ever claimed', async () => {
    const { db, store, publisher } = await setup()
    const bal = fixtureBal([fixtureRow()], 'orphaned-old-source')
    const { hash } = await import('./contracts.js')
    await store.reserveMessage(
      bal.id,
      hash({ id: bal.id, rows: bal.rows, meta: bal.meta, enrichment: bal.enrichment }),
      [fixtureIds[0]],
    )
    const request = await store.reserve(
      fixtureIds[0],
      bal.id,
      hash({ id: bal.id, rows: bal.rows, meta: bal.meta, enrichment: bal.enrichment }),
    )
    await store.saveSource(request, bal)
    await publisher.publishBal(fixtureBal([fixtureRow({ numero: 13 })], 'newer-before-claim'))
    expect(await store.cleanup(fixtureIds[0])).toBe(0)
    expect(
      await db.collection(lookupCollections.sources).countDocuments({ sourceId: request.sourceId }),
    ).toBe(0)
    await store.saveSource(request, bal)
    expect(
      await db.collection(lookupCollections.sources).countDocuments({ sourceId: request.sourceId }),
    ).toBeGreaterThan(0)
    expect(await store.cleanup(fixtureIds[0])).toBe(0)
    expect(
      await db.collection(lookupCollections.sources).countDocuments({ sourceId: request.sourceId }),
    ).toBe(0)
    expect(await publisher.publishBal(bal)).toBe('superseded')
  })

  it('resolves synthetic Corsican UUID, lowercase deprecated legacy and uppercase commune-code aliases to one document', async () => {
    const { db, publisher } = await setup()
    const admin = {
      ...fixtureAdmin,
      sourceCog: '2A999',
      context: { ...fixtureAdmin.context, code: '2A999' },
    }
    await publisher.publishBal(
      fixtureBal(
        [
          fixtureRow({
            commune_insee: '2A999',
            ban_enrich_administrative_context: admin,
            ban_enrich_legacy_deprecated_id_district: '2a999',
            ban_enrich_legacy_deprecated_id_toponym: '2a999_a001',
            ban_enrich_legacy_deprecated_id_address: '2a999_a001_00012',
          }),
        ],
        'synthetic-corsican',
      ),
    )
    const aliases = await db
      .collection(lookupCollections.aliases)
      .find({ alias: { $in: [fixtureIds[0], '2a999', '2A999'] } })
      .toArray()
    expect(aliases).toHaveLength(3)
    expect(new Set(aliases.map((alias) => alias.documentId)).size).toBe(1)
    const doc = await db.collection(lookupCollections.documents).findOne({ kind: 'district' })
    expect(doc?.payload.id).toBe('2A999')
    expect(doc?.legacyDeprecatedId).toBe('2a999')
  })
  it('publishes a multi-commune BAL per commune and resumes a failure in its second commune without reallocating either generation', async () => {
    const { db, store, publisher } = await setup()
    const secondDistrict = '00000000-0000-4000-8000-000000000101'
    const admin = {
      ...fixtureAdmin,
      districtId: secondDistrict,
      sourceCog: '96002',
      context: { ...fixtureAdmin.context, code: '96002', name: 'Autre commune fictive' },
    }
    const second = fixtureRow({
      __balRowIndex: 1,
      id_ban_commune: secondDistrict,
      id_ban_toponyme: '00000000-0000-4000-8000-000000000102',
      id_ban_adresse: '00000000-0000-4000-8000-000000000103',
      commune_insee: '96002',
      ban_enrich_administrative_context: admin,
      ban_enrich_legacy_deprecated_id_district: '96002',
      ban_enrich_legacy_deprecated_id_toponym: '96002_b002',
      ban_enrich_legacy_deprecated_id_address: '96002_b002_00012',
    })
    const bal = fixtureBal([fixtureRow(), second], 'multi-commune-source'),
      write = store.write.bind(store)
    let fail = true
    store.write = async (...args) => {
      if (args[0].districtId === secondDistrict && fail) {
        fail = false
        throw new Error('synthetic second commune interruption')
      }
      return write(...args)
    }
    await expect(publisher.publishBal(bal)).rejects.toThrow('synthetic second commune interruption')
    expect(await db.collection(lookupCollections.manifests).countDocuments()).toBe(1)
    expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(3)
    await expect(
      publisher.publishBal(fixtureBal([fixtureRow(), { ...second, numero: 13 }], bal.id)),
    ).rejects.toThrow('different payload')
    expect(await publisher.publishBal(bal)).toBe('published')
    expect(await db.collection(lookupCollections.manifests).countDocuments()).toBe(2)
    expect(await db.collection(lookupCollections.documents).countDocuments()).toBe(6)
    const requests = await db
      .collection(lookupCollections.requests)
      .find({ balId: bal.id })
      .toArray()
    expect(requests).toHaveLength(2)
    expect(requests.every((request) => request.generation === 1)).toBe(true)
    expect(await db.collection(lookupCollections.messages).countDocuments()).toBe(1)
    expect(await publisher.publishBal(bal)).toBe('duplicate')
  })

  it('never rejuvenates a global multi-commune message interrupted before its last partition reservation', async () => {
    const { db, store, publisher } = await setup()
    const secondDistrict = '00000000-0000-4000-8000-000000000101'
    const admin = {
      ...fixtureAdmin,
      districtId: secondDistrict,
      sourceCog: '96002',
      context: { ...fixtureAdmin.context, code: '96002', name: 'Autre commune fictive' },
    }
    const row = fixtureRow({
      __balRowIndex: 1,
      id_ban_commune: secondDistrict,
      id_ban_toponyme: '00000000-0000-4000-8000-000000000102',
      id_ban_adresse: '00000000-0000-4000-8000-000000000103',
      commune_insee: '96002',
      ban_enrich_administrative_context: admin,
      ban_enrich_legacy_deprecated_id_district: '96002',
      ban_enrich_legacy_deprecated_id_toponym: '96002_b002',
      ban_enrich_legacy_deprecated_id_address: '96002_b002_00012',
    })
    const original = fixtureBal([fixtureRow(), row], 'global-old'),
      reserve = store.reserve.bind(store)
    let fail = true
    store.reserve = async (...args) => {
      if (args[0] === secondDistrict && args[1] === original.id && fail) {
        fail = false
        throw new Error('interrupted before last reservation')
      }
      return reserve(...args)
    }
    await expect(publisher.publishBal(original)).rejects.toThrow(
      'interrupted before last reservation',
    )
    expect(await db.collection(lookupCollections.manifests).countDocuments()).toBe(0)
    await publisher.publishBal(fixtureBal([{ ...row, numero: 13 }], 'newer-for-second-commune'))
    await publisher.publishBal(original)
    expect(await store.manifest(secondDistrict)).toMatchObject({ generation: 2 })
    const active = await store.manifest(secondDistrict)
    const address = await db
      .collection(lookupCollections.documents)
      .findOne({ versionId: active?.versionId, kind: 'address' })
    expect(address?.payload.numero).toBe(13)
    expect(await store.manifest(fixtureIds[0])).toMatchObject({ generation: 1 })
    const requests = await db
      .collection(lookupCollections.requests)
      .find({ balId: original.id })
      .toArray()
    expect(requests).toHaveLength(2)
    expect(requests.every((request) => request.generation === 1)).toBe(true)
  })
  it('replays a source containing omitted optional address IDs through a standalone toponym refresh', async () => {
    const { db, publisher, store } = await setup()
    await publisher.publishBal(
      fixtureBal(
        [
          fixtureRow({
            numero: 99999,
            id_ban_adresse: undefined,
            ban_enrich_legacy_deprecated_id_address: undefined,
          }),
        ],
        'toponym-without-address',
      ),
    )
    const updated = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    await db
      .collection<{ _id: string }>('administrativeContexts')
      .insertOne({ _id: fixtureIds[0], ...updated })
    expect(await publisher.refreshContext(updated)).toBe('published')
    const active = await store.manifest(fixtureIds[0])
    expect(active).toMatchObject({ administrativeRevision: 2, documentCount: 2 })
  })
  it.each(['delivery', 'command'])(
    'repairs refresh bookkeeping after the new administrative manifest was already visible via %s',
    async (mode) => {
      const { db, store, publisher } = await setup()
      await publisher.publishBal(fixtureBal())
      const updated = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
      await db
        .collection<{ _id: string }>('administrativeContexts')
        .insertOne({ _id: fixtureIds[0], ...updated })
      const finish = store.finish.bind(store)
      let fail = true
      store.finish = async (...args) => {
        if (fail) {
          fail = false
          throw new Error('interrupted refresh bookkeeping')
        }
        return finish(...args)
      }
      await expect(publisher.refreshContext(updated)).rejects.toThrow(
        'interrupted refresh bookkeeping',
      )
      const active = await store.manifest(fixtureIds[0])
      if (!active) throw new Error('Missing active synthetic version')
      const versions = db.collection<{ _id: string; status: string }>(lookupCollections.versions)
      expect((await versions.findOne({ _id: active.versionId }))?.status).toBe('prepared')
      if (mode === 'command') {
        expect((await catchUpDistrict(db, fixtureIds[0], false)).state).toBe('pending')
        expect((await versions.findOne({ _id: active.versionId }))?.status).toBe('prepared')
        expect((await catchUpDistrict(db, fixtureIds[0], true)).state).toBe('caught-up')
        expect((await catchUpDistrict(db, fixtureIds[0], true)).state).toBe('current')
        expect(await store.manifest(fixtureIds[0])).toEqual(active)
      } else {
        expect(await publisher.refreshContext(updated)).toBe('duplicate')
      }
      expect((await versions.findOne({ _id: active.versionId }))?.status).toBe('published')
    },
  )
})
