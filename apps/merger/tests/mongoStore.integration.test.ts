import { randomBytes } from 'node:crypto'

import { type Db, GridFSBucket, MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  OversizedFusion,
  expectedEnrichers,
  fuseContributions,
  parseContribution,
} from '../src/contribution.js'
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
    await first.initializeCleanup()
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

  it('detects inactivity once across instances and accepts late contributions', async () => {
    const value = contribution('stalled')
    const receipts = db.collection(mergerCollections.deposits)
    const key = { _id: value.id }
    await first.receive('beautifier', value)
    await receipts.updateOne(key, { $unset: { progressAt: '' } })
    expect(await first.detectStalls(3600)).toBe(0)
    const observed = await receipts.findOne(key)
    expect(observed?.progressAt).toBeInstanceOf(Date)
    await receipts.updateOne(key, { $set: { progressAt: new Date(0) } })
    await second.receive('beautifier', value)
    const counts = await Promise.all([first.detectStalls(3600), second.detectStalls(3600)])
    expect(counts.sort()).toEqual([0, 1])
    const delayed = await receipts.findOne(key)
    expect(delayed).toMatchObject({
      status: 'pending',
      blockage: { reason: 'missing-contributions' },
      contributions: observed?.contributions,
    })
    await second.receive('postal-code', value)
    expect(await receipts.findOne(key)).not.toHaveProperty('blockage')
    expect(await first.detectStalls(3600)).toBe(0)
    await complete(value.id)
    await receipts.updateOne(key, { $set: { progressAt: new Date(0) } })
    expect(await first.detectStalls(3600)).toBe(0)
    await second.finalize(value.id, async (rows) => {
      expect(fuseContributions(rows).id).toBe(value.id)
    })
    expect(await receipts.findOne(key)).toMatchObject({ status: 'published' })
  })

  it('keeps one oversize diagnosis and all five bodies until a successful retry', async () => {
    const value = await complete('too-large')
    const receipts = db.collection(mergerCollections.deposits)
    const key = { _id: value.id }
    const fail = async () => {
      throw new OversizedFusion()
    }
    await expect(first.finalize(value.id, fail)).rejects.toBeInstanceOf(OversizedFusion)
    const blocked = await receipts.findOne(key)
    expect(blocked).toMatchObject({ status: 'pending', blockage: { reason: 'ready-too-large' } })
    await expect(second.finalize(value.id, fail)).rejects.toBeInstanceOf(OversizedFusion)
    expect(await receipts.findOne(key)).toEqual(blocked)
    await first.cleanPublishedBatch()
    await second.finalize(value.id, async (rows) => {
      expect(Object.keys(rows)).toHaveLength(5)
    })
    expect(await receipts.findOne(key)).not.toHaveProperty('blockage')
  })

  it('reserves one notification, retries the same event and ignores late confirmations', async () => {
    const value = contribution('retry-report')
    const receipts = db.collection(mergerCollections.deposits)
    const key = { _id: value.id }
    await first.receive('beautifier', value)
    await receipts.updateOne(key, { $set: { progressAt: new Date(0) } })
    await first.detectStalls(3600)
    const send = vi.fn().mockRejectedValueOnce(new Error('unrouted'))
    await expect(first.reportBlockages(send)).rejects.toThrow('unrouted')
    await second.reportBlockages(send)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1]).toEqual(expectedEnrichers.slice(1))
    await receipts.updateOne(key, { $set: { 'blockage.retryAt': new Date(0) } })
    await Promise.all([first.reportBlockages(send), second.reportBlockages(send)])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].eventId).toEqual(send.mock.calls[0][0].eventId)
    expect(send.mock.calls[1][0].since).toEqual(send.mock.calls[0][0].since)
    await first.reportBlockages(send)
    expect(send).toHaveBeenCalledTimes(2)
    expect((await receipts.findOne(key))?.blockage.reportedAt).toBeInstanceOf(Date)
    await first.receive('postal-code', value)
    await receipts.updateOne(key, { $set: { progressAt: new Date(0) } })
    await second.detectStalls(3600)
    await second.reportBlockages(async (item) => {
      expect(item.eventId).not.toEqual(send.mock.calls[0][0].eventId)
      await first.receive('target-key', value)
    })
    expect(await receipts.findOne(key)).not.toHaveProperty('blockage')
    await complete(value.id)
    await first.finalize(value.id, async (rows) => {
      expect(Object.keys(rows)).toHaveLength(5)
    })
  })

  it('keeps contributions larger than BSON across clients and deletes the published bodies', async () => {
    const value = contribution('large-restart', { source: 'a'.repeat(17 * 1024 * 1024) })
    expect(await first.receive('target-key', value)).toEqual({
      status: 'pending',
      missing: ['beautifier', 'old-district', 'postal-code', 'ban-district-admin'],
    })
    expect(await first.receive('beautifier', value)).toEqual({
      status: 'pending',
      missing: ['old-district', 'postal-code', 'ban-district-admin'],
    })
    const files = db.collection(`${mergerCollections.bucket}.files`)
    expect(await files.countDocuments({ length: { $gt: 16 * 1024 * 1024 } })).toBe(2)
    expect(await second.receive('old-district', value)).toEqual({
      status: 'pending',
      missing: ['postal-code', 'ban-district-admin'],
    })
    expect(await second.receive('postal-code', value)).toEqual({
      status: 'pending',
      missing: ['ban-district-admin'],
    })
    expect(await second.receive('ban-district-admin', value)).toEqual({ status: 'ready' })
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

  it.each(expectedEnrichers)('waits for %s even after a duplicate and a restart', async (last) => {
    const value = contribution(`waiting-${last}`)
    const others = expectedEnrichers.filter((name) => name !== last)
    for (const name of others) await first.receive(name, value)
    expect(await second.receive(others[0], value)).toEqual({ status: 'pending', missing: [last] })

    const publish = vi.fn()
    await expect(second.finalize(value.id, publish)).rejects.toThrow('in progress')
    expect(publish).not.toHaveBeenCalled()
    expect(await second.receive(last, value)).toEqual({ status: 'ready' })
    await second.finalize(value.id, publish)
    await first.finalize(value.id, publish)
    expect(publish).toHaveBeenCalledOnce()
    expect(fuseContributions(publish.mock.calls[0][0])).toEqual(value)
  })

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
      missing: ['target-key', 'old-district', 'postal-code', 'ban-district-admin'],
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
    const value = parseContribution({
      id: 'confirm-before-record',
      rows: [
        { __balRowIndex: 0, id_ban_commune: 'abc' },
        {
          __balRowIndex: 1,
          id_ban_commune: 'ABC',
          ban_enrich_administrative_context: { revision: 1 },
        },
      ],
    })
    for (const enricher of expectedEnrichers) await first.receive(enricher, value)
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
    expect(JSON.parse(results[0]).rows).toEqual([
      {
        __balRowIndex: 0,
        id_ban_commune: 'abc',
        ban_enrich_administrative_context: { revision: 1 },
      },
      { __balRowIndex: 1, id_ban_commune: 'ABC' },
    ])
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
    expect(await second.receive('postal-code', value)).toEqual({ status: 'published' })
    expect(await second.receive('beautifier', value)).toEqual({ status: 'published' })
    expect(
      await db.collection(`${mergerCollections.bucket}.chunks`).countDocuments({
        files_id: fileId,
      }),
    ).toBe(0)
  })

  it('retains the published bodies until due, then removes only the bodies linked to the receipt', async () => {
    const pending = contribution('keep-pending')
    await first.receive('beautifier', pending)
    const value = await complete('retained-publication')
    const store = createMongoMergerStore(db, 3_600)
    await store.finalize(value.id, vi.fn())
    const receipts = db.collection(mergerCollections.deposits)
    const retained = await receipts.findOne({ _id: value.id })
    const pendingReceipt = await receipts.findOne({ _id: pending.id })
    const fileIds = expectedEnrichers.map((name) => retained?.contributions[name].fileId)
    const pendingFile = pendingReceipt?.contributions.beautifier.fileId
    const files = db.collection(`${mergerCollections.bucket}.files`)
    const chunks = db.collection(`${mergerCollections.bucket}.chunks`)
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(5)

    expect(await first.receive('beautifier', value)).toEqual({ status: 'published' })
    expect(await second.cleanPublishedBatch()).toMatchObject({ cleaned: 0, failed: 0, overdue: 0 })
    expect(await receipts.findOne({ _id: value.id })).toEqual(retained)
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(5)

    await receipts.updateOne({ _id: value.id }, { $set: { bodyCleanupAt: new Date(0) } })
    expect(await second.cleanPublishedBatch()).toMatchObject({ cleaned: 1, failed: 0, overdue: 0 })
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(0)
    expect(await chunks.countDocuments({ files_id: { $in: fileIds } })).toBe(0)
    expect(await files.countDocuments({ _id: pendingFile })).toBe(1)
    expect(await receipts.findOne({ _id: pending.id })).toEqual(pendingReceipt)
    expect(await receipts.findOne({ _id: value.id })).toMatchObject({
      status: 'published',
      cleaned: true,
      sourceDigest: retained?.sourceDigest,
      contributions: retained?.contributions,
    })
  })

  it('resumes a partial cleanup after reservation expiry without redelivery', async () => {
    const value = await complete('sweep-partial')
    const store = createMongoMergerStore(db, 3_600)
    await store.finalize(value.id, vi.fn())
    const receipts = db.collection(mergerCollections.deposits)
    const retained = await receipts.findOne({ _id: value.id })
    const fileIds = expectedEnrichers.map((name) => retained?.contributions[name].fileId)
    const files = db.collection(`${mergerCollections.bucket}.files`)
    const chunks = db.collection(`${mergerCollections.bucket}.chunks`)
    await receipts.updateOne({ _id: value.id }, { $set: { bodyCleanupAt: new Date(0) } })
    const remove = GridFSBucket.prototype.delete
    const fault = vi.spyOn(GridFSBucket.prototype, 'delete').mockImplementation(function (
      this: GridFSBucket,
      fileId,
    ) {
      if (fileId.equals(fileIds[1])) return Promise.reject(new Error('Fictive deletion failure'))
      return remove.call(this, fileId)
    })
    try {
      expect(await first.cleanPublishedBatch()).toMatchObject({
        cleaned: 0,
        failed: 1,
        overdue: 1,
        oldestOverdueSeconds: expect.any(Number),
      })
      expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(4)
      expect(await second.cleanPublishedBatch()).toMatchObject({
        cleaned: 0,
        failed: 0,
        overdue: 1,
      })
    } finally {
      fault.mockRestore()
    }

    await receipts.updateOne({ _id: value.id }, { $set: { bodyCleanupRetryAt: new Date(0) } })
    expect(await second.cleanPublishedBatch()).toMatchObject({ cleaned: 1, failed: 0, overdue: 0 })
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(0)
    expect(await chunks.countDocuments({ files_id: { $in: fileIds } })).toBe(0)
  })

  it('can clean a historical receipt without contributions from the two new services', async () => {
    const value = contribution('historic-publication')
    for (const enricher of ['beautifier', 'target-key', 'old-district'] as const) {
      await first.receive(enricher, value)
    }
    const receipts = db.collection(mergerCollections.deposits)
    const previous = await receipts.findOne({ _id: value.id })
    const files = db.collection(`${mergerCollections.bucket}.files`)
    const fileIds = Object.values(previous?.contributions ?? {}).map(
      (entry) => (entry as { fileId: ObjectId }).fileId,
    )
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(3)
    await receipts.updateOne({ _id: value.id }, { $set: { status: 'published' } })
    await expect(second.receive('postal-code', value)).rejects.toThrow(
      'Conflicting enrichment replay',
    )
    expect(await second.receive('beautifier', value)).toEqual({ status: 'published' })
    expect(await files.countDocuments({ _id: { $in: fileIds } })).toBe(0)
    expect(await receipts.findOne({ _id: value.id })).toMatchObject({
      status: 'published',
      cleaned: true,
    })
  })

  it('lets two sweepers reserve a published receipt only once', async () => {
    const value = await complete('sweep-concurrent')
    await createMongoMergerStore(db, 3_600).finalize(value.id, vi.fn())
    const receipts = db.collection(mergerCollections.deposits)
    await receipts.updateOne({ _id: value.id }, { $set: { bodyCleanupAt: new Date(0) } })
    const remove = vi.spyOn(GridFSBucket.prototype, 'delete')
    try {
      const results = await Promise.all([first.cleanPublishedBatch(), second.cleanPublishedBatch()])
      expect(results.map(({ cleaned }) => cleaned).sort()).toEqual([0, 1])
      expect(results.map(({ failed }) => failed)).toEqual([0, 0])
      expect(remove).toHaveBeenCalledTimes(expectedEnrichers.length)
      expect(await receipts.findOne({ _id: value.id })).toMatchObject({ cleaned: true })
    } finally {
      remove.mockRestore()
    }
  })

  it('starts the full retention delay when discovering a published legacy receipt without a date', async () => {
    const value = await complete('sweep-legacy')
    const store = createMongoMergerStore(db, 3_600)
    await store.finalize(value.id, vi.fn())
    const receipts = db.collection(mergerCollections.deposits)
    await receipts.updateOne({ _id: value.id }, { $unset: { cleaned: '', bodyCleanupAt: '' } })
    expect(await store.cleanPublishedBatch()).toMatchObject({ cleaned: 0, failed: 0, overdue: 0 })
    const scheduled = await receipts.findOne({ _id: value.id })
    expect(scheduled).toMatchObject({
      cleaned: false,
      bodyCleanupAt: expect.any(Date),
    })
    expect(scheduled?.bodyCleanupAt.getTime()).toBeGreaterThan(Date.now())
    expect(await store.cleanPublishedBatch()).toMatchObject({ cleaned: 0, failed: 0, overdue: 0 })
    expect(await receipts.findOne({ _id: value.id })).toEqual(scheduled)
  })
})
