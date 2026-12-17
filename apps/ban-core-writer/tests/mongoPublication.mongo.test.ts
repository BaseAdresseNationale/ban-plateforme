import { randomBytes } from 'node:crypto'

import { type Db, MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { getBanObjectsFromBalRows } from '../src/helper.js'
import { createMongoPublication, publicationCollections as names } from '../src/mongoPublication.js'

const enabled = process.env.RUN_BAN_WRITER_MONGO_TESTS === '1'
const prefix = `ban_writer_publication_${randomBytes(6).toString('hex')}_`
const databases: Db[] = []
const row = {
  commune_insee: '96001',
  commune_nom: 'Fictive',
  voie_nom: 'Fictive',
  numero: '0',
  id_ban_commune: '00000000-0000-4000-8000-000000000001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
  id_ban_adresse: '00000000-0000-4000-8000-000000000003',
}
const objects = (number = '0', withIds = true) =>
  getBanObjectsFromBalRows([{ ...row, numero: number }], 'fra', withIds)
const receipt = (rank: number, withIds = true) => ({
  id: `fictive-${rank}`,
  fingerprint: rank.toString(16).padStart(64, '0'),
  rank: String(rank),
  postgres_done: true,
  with_ids: withIds,
})

describe.skipIf(!enabled)('standalone MongoDB publication versions', () => {
  let client: MongoClient
  beforeAll(async () => {
    const url = new URL(process.env.WRITER_TEST_MONGO_URL ?? '')
    expect(url.hostname).toBe('127.0.0.1')
    expect(url.port).not.toBe('27017')
    client = new MongoClient(url.toString())
    await client.connect()
  })
  afterAll(async () => {
    for (const db of databases) {
      if (!db.databaseName.startsWith(prefix)) throw new Error('Unowned test database')
      await db.dropDatabase()
    }
    await client?.close()
  })
  async function setup() {
    const db = client.db(`${prefix}${databases.length}`)
    databases.push(db)
    // Les mêmes handles permettent de provoquer les fenêtres de panne sans changer le socle.
    const original = db.collection.bind(db)
    const handles = new Map<string, ReturnType<Db['collection']>>()
    vi.spyOn(db, 'collection').mockImplementation((name: string, options) => {
      if (!handles.has(name)) handles.set(name, original(name, options))
      return handles.get(name) as ReturnType<Db['collection']>
    })
    const store = createMongoPublication(db)
    await store.initialize()
    return { db, store }
  }
  it('keeps the active version intact during partial preparation, then resumes immutable writes', async () => {
    const { db, store } = await setup()
    await store.publish(receipt(1), objects(), true)
    const previous = await store.manifest('96001')
    const collection = db.collection(names.documents)
    const update = collection.updateOne.bind(collection)
    let writes = 0
    const fault = vi.spyOn(collection, 'updateOne').mockImplementation(async (...args) => {
      if (++writes === 2) throw new Error('Synthetic partial preparation failure')
      return update(...args)
    })
    await expect(store.publish(receipt(2), objects('12'), true)).rejects.toThrow(
      'partial preparation',
    )
    expect(await store.manifest('96001')).toEqual(previous)
    expect(await collection.countDocuments({ version: previous?.version })).toBe(3)
    fault.mockRestore()
    await store.publish(receipt(2), objects('12'), true)
    const next = await store.manifest('96001')
    expect(next?.rank).toBe('2')
    expect(await collection.countDocuments({ version: next?.version })).toBe(3)
  })
  it('recognizes a crash after the switch without creating another publication', async () => {
    const { db, store } = await setup()
    await store.publish(receipt(1), objects(), true)
    const previous = await store.manifest('96001')
    const fresh = createMongoPublication(db)
    await fresh.publish(receipt(1), objects(), true)
    expect(await fresh.manifest('96001')).toEqual(previous)
    expect(await db.collection(names.documents).countDocuments()).toBe(3)
    expect(await db.collection(names.versions).countDocuments()).toBe(1)
  })
  it('uses one normalized COG for preparation, replay and manifest lookup', async () => {
    const { db, store } = await setup()
    const padded = ' \t96001\u00a0'
    const withPaddedCog = (number: string) => {
      const input = objects(number)
      for (const entities of Object.values(input)) {
        for (const entity of Object.values(entities)) {
          const insee = entity.meta.insee as { cog: string }
          insee.cog = padded
        }
      }
      return input
    }

    const version = await store.prepare(padded, receipt(1), withPaddedCog('0'), true)
    expect(version).toMatchObject({ partition: '96001', count: 3 })
    await store.activate(version)
    expect(await store.prepare('96001', receipt(1), objects(), true)).toEqual(version)
    await store.publish(receipt(1), objects(), true)
    expect(await db.collection(names.versions).countDocuments()).toBe(1)

    const active = await store.manifest(padded)
    expect(active).toEqual(await store.manifest('96001'))
    expect(active?.count).toBe(3)
  })
  it('rejects activation before completion and rejects an older completed version', async () => {
    const { db, store } = await setup()
    const old = await store.prepare('96001', receipt(1), objects(), true)
    const partial = { ...old, _id: 'missing-version' }
    await expect(store.activate(partial)).rejects.toThrow('incomplète')
    await store.publish(receipt(2), objects('12'), true)
    await expect(store.activate(old)).rejects.toThrow('plus récent')
    expect((await store.manifest('96001'))?.rank).toBe('2')
    expect(await db.collection(names.documents).countDocuments({ version: old._id })).toBe(3)
  })
  it('uses the same partition when a no-ID publication is replaced by one with IDs', async () => {
    const { db, store } = await setup()
    await store.publish(receipt(1, false), objects('0', false), false)
    const fallback = await store.manifest('96001')
    const docs = await db.collection(names.documents).find({ version: fallback?.version }).toArray()
    expect(JSON.stringify(docs.map((doc) => doc.payload))).not.toMatch(/no-id-|00000000-0000/)
    expect(docs.map((doc) => doc.payload).every((payload) => !Object.hasOwn(payload, 'id'))).toBe(
      true,
    )
    await store.publish(receipt(2), objects('12'), true)
    const active = await store.manifest('96001')
    expect(active?._id).toBe(fallback?._id)
    expect(active?.rank).toBe('2')
    expect(await db.collection(names.manifests).countDocuments()).toBe(1)
  })
  it('leaves the old version active when one projected document exceeds the real BSON limit', async () => {
    const { store } = await setup()
    await store.publish(receipt(1), objects(), true)
    const before = await store.manifest('96001')
    const oversized = objects()
    oversized.districts[row.id_ban_commune].labels = [
      { isoCode: 'fra', value: 'x'.repeat(16 * 1024 * 1024) },
    ]
    await expect(store.publish(receipt(2), oversized, true)).rejects.toThrow('limite BSON')
    expect(await store.manifest('96001')).toEqual(before)
  })
  it('switches communes independently when a multicommunal preparation fails', async () => {
    const { db, store } = await setup()
    const initial = getBanObjectsFromBalRows(
      [
        row,
        {
          ...row,
          commune_insee: '96002',
          id_ban_commune: '00000000-0000-4000-8000-000000000011',
          id_ban_toponyme: '00000000-0000-4000-8000-000000000012',
          id_ban_adresse: '00000000-0000-4000-8000-000000000013',
        },
      ],
      'fra',
    )
    await store.publish(receipt(1), initial, true)
    const second = await store.manifest('96002')
    const collection = db.collection(names.documents)
    const update = collection.updateOne.bind(collection)
    const fault = vi.spyOn(collection, 'updateOne').mockImplementation(async (...args) => {
      if (Array.isArray(args[1])) throw new Error('Unexpected update pipeline')
      const payload = (args[1].$setOnInsert as { payload: { meta: { insee: { cog: string } } } })
        .payload
      if (payload.meta.insee.cog === '96002') throw new Error('Synthetic second commune failure')
      return update(...args)
    })
    await expect(store.publish(receipt(2), initial, true)).rejects.toThrow('second commune')
    expect((await store.manifest('96001'))?.rank).toBe('2')
    expect(await store.manifest('96002')).toEqual(second)
    fault.mockRestore()
    await store.publish(receipt(2), initial, true)
    expect((await store.manifest('96002'))?.rank).toBe('2')
  })
  it('uses one version under concurrent preparations and keeps the highest activation rank', async () => {
    const { db, store } = await setup()
    await Promise.all(Array.from({ length: 5 }, () => store.publish(receipt(1), objects(), true)))
    expect(await db.collection(names.versions).countDocuments()).toBe(1)
    expect(await db.collection(names.documents).countDocuments()).toBe(3)
    const outcomes = await Promise.allSettled([
      store.publish(receipt(2), objects('12'), true),
      store.publish(receipt(3), objects('13'), true),
    ])
    expect(outcomes[1].status).toBe('fulfilled')
    expect((await store.manifest('96001'))?.rank).toBe('3')
  })
  it('refuses projection without the canonical persistence decision', async () => {
    const { db, store } = await setup()
    await expect(
      store.publish({ ...receipt(1), postgres_done: false }, objects(), true),
    ).rejects.toThrow('canonique')
    expect(await db.collection(names.manifests).countDocuments()).toBe(0)
    expect(await db.collection(names.documents).countDocuments()).toBe(0)
  })
})
