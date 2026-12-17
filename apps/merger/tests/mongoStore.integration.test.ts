import { randomBytes } from 'node:crypto'

import { type Db, MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { expectedEnrichers, fuseContributions, parseContribution } from '../src/contribution.js'
import { createMongoMergerStore, mergerCollections } from '../src/mongoStore.js'

const enabled = process.env.RUN_BAN_MERGER_MONGO_TESTS === '1'

describe.skipIf(!enabled)('merger shared state on MongoDB with GridFS', () => {
  const name = `ban_merger_test_${randomBytes(8).toString('hex')}`
  let client: MongoClient
  let peer: MongoClient
  let db: Db
  let first: ReturnType<typeof createMongoMergerStore>
  let second: ReturnType<typeof createMongoMergerStore>

  beforeAll(async () => {
    const url = new URL(process.env.MERGER_TEST_MONGO_URL ?? '')
    expect(url.protocol).toBe('mongodb:')
    expect(url.hostname).toBe('127.0.0.1')
    expect(url.port).not.toBe('')
    expect(url.port).not.toBe('27017')
    expect(['', '/']).toContain(url.pathname)
    client = new MongoClient(url.toString())
    peer = new MongoClient(url.toString())
    await Promise.all([client.connect(), peer.connect()])
    db = client.db(name)
    first = createMongoMergerStore(db)
    second = createMongoMergerStore(peer.db(name))
  })

  afterAll(async () => {
    try {
      if (db?.databaseName === name) await db.dropDatabase()
    } finally {
      await Promise.all([client?.close(), peer?.close()])
    }
  })

  const contribution = (id: string, extra?: Record<string, unknown>) =>
    parseContribution({ id, rows: [{ __balRowIndex: 0, voie_nom: 'Fictive', ...extra }] })

  async function complete(id: string) {
    const value = contribution(id)
    for (const enricher of expectedEnrichers) await first.receive(enricher, value)
    return value
  }

  it('keeps contributions larger than BSON across clients and deletes the published bodies', async () => {
    const value = contribution('large-restart', { source: 'a'.repeat(17 * 1024 * 1024) })
    expect(await first.receive('target-key', value)).toEqual({
      status: 'pending',
      missing: ['beautifier', 'old-district'],
    })
    expect(await first.receive('beautifier', value)).toEqual({
      status: 'pending',
      missing: ['old-district'],
    })
    const files = db.collection(`${mergerCollections.bucket}.files`)
    expect(await files.countDocuments({ length: { $gt: 16 * 1024 * 1024 } })).toBe(2)
    expect(await second.receive('old-district', value)).toEqual({ status: 'ready' })
    const publish = vi.fn(async (received, renew) => {
      await renew()
      expect(fuseContributions(received).rows[0].source?.length).toBe(17 * 1024 * 1024)
    })
    await second.finalize(value.id, publish)
    expect(publish).toHaveBeenCalledOnce()
    expect(await files.countDocuments()).toBe(0)
    expect(await db.collection(`${mergerCollections.bucket}.chunks`).countDocuments()).toBe(0)
    expect(await first.receive('beautifier', value)).toEqual({ status: 'published' })
    const unexpected = vi.fn()
    await first.finalize(value.id, unexpected)
    expect(unexpected).not.toHaveBeenCalled()
  }, 45_000)

  it('does not replace the first accepted body or combine different sources', async () => {
    const value = contribution('conflict')
    await first.receive('beautifier', value)
    await expect(
      second.receive(
        'beautifier',
        contribution(value.id, {
          ban_enrich_beautified_suffixe: 'bis',
        }),
      ),
    ).rejects.toThrow('Conflicting enrichment replay')
    await expect(
      second.receive(
        'target-key',
        contribution(value.id, {
          voie_nom: 'Autre source',
        }),
      ),
    ).rejects.toThrow('Contributions disagree on source rows or metadata')
    expect(await second.receive('beautifier', value)).toEqual({
      status: 'pending',
      missing: ['target-key', 'old-district'],
    })
  })

  it('gives only one client the lease and allows the other client to recover it after expiration', async () => {
    const value = await complete('lease-recovery')
    let entered = () => {}
    let proceed = () => {}
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const gate = new Promise<void>((resolve) => {
      proceed = resolve
    })
    const formerPublish = vi.fn()
    const old = first.finalize(value.id, async (_contributions, renew) => {
      entered()
      await gate
      await renew()
      formerPublish()
    })
    // Enregistre le rejet avant d'autoriser la reprise de l'ancien détenteur.
    const rejected = expect(old).rejects.toThrow('Merger finalization lease was lost')
    try {
      await started
      const publish = vi.fn()
      await expect(second.finalize(value.id, publish)).rejects.toThrow(
        'Merger finalization is in progress',
      )
      expect(publish).not.toHaveBeenCalled()
      await db
        .collection(mergerCollections.deposits)
        .updateOne({ _id: value.id }, { $set: { 'lease.until': new Date(0) } })
      await second.finalize(value.id, publish)
      expect(publish).toHaveBeenCalledOnce()
    } finally {
      proceed()
    }
    await rejected
    expect(formerPublish).not.toHaveBeenCalled()
  })

  it('replays the same result after a failure between publication and recording', async () => {
    const value = await complete('confirm-before-record')
    const results: string[] = []
    await expect(
      first.finalize(value.id, async (received, renew) => {
        await renew()
        results.push(JSON.stringify(fuseContributions(received)))
        throw new Error('Fictive interruption before recording')
      }),
    ).rejects.toThrow('Fictive interruption before recording')
    await second.finalize(value.id, async (received, renew) => {
      await renew()
      results.push(JSON.stringify(fuseContributions(received)))
    })
    expect(results).toHaveLength(2)
    expect(results[0]).toBe(results[1])
    expect(await first.receive('target-key', value)).toEqual({ status: 'published' })
  })

  it('can clean existing fragments again after the terminal receipt survives', async () => {
    const value = await complete('retry-cleanup')
    await first.finalize(value.id, vi.fn())
    const collection = db.collection(mergerCollections.deposits)
    const deposit = await collection.findOne({ _id: value.id })
    const fileId = deposit?.contributions.beautifier.fileId
    expect(fileId).toBeInstanceOf(ObjectId)
    await db.collection(`${mergerCollections.bucket}.chunks`).insertOne({
      files_id: fileId,
      n: 0,
      data: Buffer.from('fragment fictif'),
    })
    await collection.updateOne({ _id: value.id }, { $unset: { cleaned: '' } })
    expect(await second.receive('beautifier', value)).toEqual({ status: 'published' })
    expect(
      await db.collection(`${mergerCollections.bucket}.chunks`).countDocuments({
        files_id: fileId,
      }),
    ).toBe(0)
  })
})
