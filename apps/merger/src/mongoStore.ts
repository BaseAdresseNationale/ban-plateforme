import { Readable } from 'node:stream'
import { text } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'

import {
  type Db,
  GridFSBucket,
  MongoRuntimeError,
  ObjectId,
  ReadPreference,
  type WithId,
} from 'mongodb'

import type { MergerStore } from './consumer.js'
import {
  type Contribution,
  type Enricher,
  InvalidContribution,
  OversizedFusion,
  contributionDigest,
  expectedEnrichers,
  parseContribution,
} from './contribution.js'

export const mergerCollections = {
  deposits: 'balMergerDeposits',
  bucket: 'balMergerContributions',
} as const

interface StoredContribution {
  fileId: ObjectId
  digest: string
}

interface Deposit {
  _id: string
  sourceDigest: string
  status: 'pending' | 'published'
  contributions: Partial<Record<Enricher, StoredContribution>>
  progressAt?: Date
  blockage?: {
    reason: 'missing-contributions' | 'ready-too-large'
    since: Date
    eventId: ObjectId
    retryAt?: Date
    reportedAt?: Date
  }
  lease?: { token: ObjectId; until: Date }
  cleaned?: boolean
  bodyCleanupAt?: Date
  bodyCleanupRetryAt?: Date
}

export type Blockage = NonNullable<Deposit['blockage']>

const blockage = (reason: Blockage['reason']) => ({
  reason,
  since: '$$NOW',
  eventId: new ObjectId(),
})

const publicationLeaseSeconds = 30
const cleanupBatchSize = 25
const cleanupBacklogLimit = 100
export const bodyCleanupIntervalSeconds = 300

const afterSeconds = (amount: number) => ({
  $dateAdd: { startDate: '$$NOW', unit: 'second', amount },
})

const dueCleanup = {
  status: 'published' as const,
  cleaned: false,
  $expr: { $lte: ['$bodyCleanupAt', '$$NOW'] },
}

function* serializeContribution(contribution: Contribution) {
  yield `{"id":${JSON.stringify(contribution.id)},`
  if (contribution.meta) yield `"meta":${JSON.stringify(contribution.meta)},`
  yield '"rows":['
  for (const [index, row] of contribution.rows.entries()) {
    if (index > 0) yield ','
    yield JSON.stringify(row)
  }
  yield ']}'
}

const completeDepositFilter = Object.fromEntries(
  expectedEnrichers.map((name) => [`contributions.${name}`, { $exists: true }]),
)

function duplicateKey(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}

export function createMongoMergerStore(db: Db, bodyRetentionSeconds = 0) {
  const writeConcern = { w: 'majority' as const, j: true }
  const deposits = db.collection<Deposit>(mergerCollections.deposits, {
    writeConcern,
    readPreference: 'primary',
  })
  const bucket = new GridFSBucket(db, {
    bucketName: mergerCollections.bucket,
    writeConcern,
    readPreference: new ReadPreference('primary'),
  })

  async function removeFile(fileId: ObjectId): Promise<void> {
    try {
      await bucket.delete(fileId)
    } catch (error) {
      // Le pilote supprime également les fragments lorsque le fichier a déjà disparu.
      if (
        !(error instanceof MongoRuntimeError) ||
        error.message !== `File not found for id ${fileId}`
      ) {
        throw error
      }
    }
  }

  async function scheduleLegacyCleanup(id?: string) {
    // Les anciens reçus publiés non nettoyés n'ont ni échéance ni indicateur.
    return deposits.findOneAndUpdate(
      {
        ...(id === undefined ? {} : { _id: id }),
        status: 'published',
        cleaned: { $exists: false },
        bodyCleanupAt: { $exists: false },
      },
      [{ $set: { cleaned: false, bodyCleanupAt: afterSeconds(bodyRetentionSeconds) } }],
      { projection: { _id: 1 } },
    )
  }

  async function cleanNextPublished(id?: string): Promise<'empty' | 'cleaned' | 'failed'> {
    // La réservation limite la concurrence et fixe le délai avant un nouvel essai.
    const deposit = await deposits.findOneAndUpdate(
      {
        ...(id === undefined ? {} : { _id: id }),
        ...dueCleanup,
        bodyCleanupAt: id === undefined ? { $lte: new Date() } : { $exists: true },
        $or: [
          { bodyCleanupRetryAt: { $exists: false } },
          { $expr: { $lte: ['$bodyCleanupRetryAt', '$$NOW'] } },
        ],
      },
      [{ $set: { bodyCleanupRetryAt: afterSeconds(bodyCleanupIntervalSeconds) } }],
      { sort: { bodyCleanupAt: 1, _id: 1 } },
    )
    if (!deposit) return 'empty'
    try {
      // Un reçu historique peut contenir les trois contributions du parcours précédent.
      for (const contribution of Object.values(deposit.contributions)) {
        await removeFile(contribution.fileId)
      }
      await deposits.updateOne(
        { _id: deposit._id, status: 'published' },
        { $set: { cleaned: true }, $unset: { bodyCleanupAt: '', bodyCleanupRetryAt: '' } },
      )
      return 'cleaned'
    } catch {
      return 'failed'
    }
  }

  async function cleanPublished(id: string) {
    try {
      await scheduleLegacyCleanup(id)
      if ((await cleanNextPublished(id)) !== 'failed') return
    } catch {
      // Le reçu publié reste utilisable même si la maintenance échoue.
    }
    console.error('[merger] Nettoyage des contributions différé')
  }

  async function loadDeposit(id: string): Promise<WithId<Deposit>> {
    const deposit = await deposits.findOne({ _id: id })
    if (!deposit) throw new Error('Missing merger deposit')
    return deposit
  }

  function state(deposit: Deposit, enricher: Enricher, digest: string) {
    const previous = deposit.contributions[enricher]
    if (previous?.digest !== digest) throw new InvalidContribution('Conflicting enrichment replay')
    if (deposit.status === 'published') return { status: 'published' } as const
    const missing = expectedEnrichers.filter((name) => !deposit.contributions[name])
    return missing.length
      ? ({ status: 'pending', missing } as const)
      : ({ status: 'ready' } as const)
  }

  async function readContribution(id: string, reference: StoredContribution) {
    const serialized = await text(bucket.openDownloadStream(reference.fileId))
    const contribution = parseContribution(serialized)
    if (contribution.id !== id || contributionDigest(contribution) !== reference.digest) {
      throw new Error('Stored contribution mismatch')
    }
    return contribution
  }

  function lease(token: ObjectId) {
    return { token, until: afterSeconds(publicationLeaseSeconds) }
  }

  const store: MergerStore = {
    async receive(enricher, contribution) {
      const { id } = contribution
      const sourceDigest = contributionDigest(contribution, true)
      const digest = contributionDigest(contribution)
      try {
        await deposits.updateOne(
          { _id: id },
          { $setOnInsert: { sourceDigest, status: 'pending', contributions: {} } },
          { upsert: true },
        )
      } catch (error) {
        if (!duplicateKey(error)) throw error
      }
      const previous = await loadDeposit(id)
      if (previous.sourceDigest !== sourceDigest) {
        throw new InvalidContribution('Contributions disagree on source rows or metadata')
      }
      if (previous.status === 'published' || previous.contributions[enricher]) {
        const result = state(previous, enricher, digest)
        if (result.status === 'published' && !previous.cleaned) await cleanPublished(id)
        return result
      }

      const fileId = new ObjectId()
      try {
        await pipeline(
          Readable.from(serializeContribution(contribution)),
          bucket.openUploadStreamWithId(fileId, enricher),
        )
      } catch (error) {
        await removeFile(fileId).catch(() =>
          console.error('[merger] Nettoyage du transfert différé'),
        )
        throw error
      }
      const key = `contributions.${enricher}`
      // Si la réponse de MongoDB est perdue, l'écriture peut avoir réussi.
      // Seul un échec certain de la mise à jour autorise la suppression du fichier.
      const linked = await deposits.updateOne(
        { _id: id, status: 'pending', [key]: { $exists: false } },
        {
          $set: { [key]: { fileId, digest } },
          $currentDate: { progressAt: true },
          $unset: { blockage: '' },
        },
      )
      if (linked.matchedCount !== 1) {
        await removeFile(fileId).catch(() =>
          console.error('[merger] Nettoyage du transfert différé'),
        )
      }
      const deposit = await loadDeposit(id)
      const result = state(deposit, enricher, digest)
      if (result.status === 'published' && !deposit.cleaned) await cleanPublished(id)
      return result
    },

    async finalize(id, publish) {
      const token = new ObjectId()
      const owned = { _id: id, status: 'pending' as const, 'lease.token': token }
      const claim = await deposits.findOneAndUpdate(
        {
          _id: id,
          status: 'pending',
          ...completeDepositFilter,
          $or: [{ lease: { $exists: false } }, { $expr: { $lte: ['$lease.until', '$$NOW'] } }],
        },
        [{ $set: { lease: lease(token) } }],
        { returnDocument: 'after' },
      )
      if (!claim) {
        const previous = await loadDeposit(id)
        if (previous.status === 'published') {
          if (!previous.cleaned) await cleanPublished(id)
          return
        }
        // Une livraison en attente du bail doit survivre à l'arrêt de son détenteur.
        throw new Error('Merger finalization is in progress')
      }

      const renew = async () => {
        const result = await deposits.updateOne(owned, [{ $set: { lease: lease(token) } }])
        if (result.matchedCount !== 1) throw new Error('Merger finalization lease was lost')
      }

      const heartbeat = setInterval(
        () => {
          void renew().catch(() => undefined)
        },
        (publicationLeaseSeconds * 1_000) / 3,
      )
      heartbeat.unref()

      try {
        let contributions: Record<Enricher, Contribution>
        try {
          const entries: [Enricher, Contribution][] = []
          for (const enricher of expectedEnrichers) {
            const reference = claim.contributions[enricher]
            if (!reference) throw new Error('Missing enrichment contribution')
            entries.push([enricher, await readContribution(id, reference)])
          }
          contributions = Object.fromEntries(entries) as Record<Enricher, Contribution>
        } catch {
          throw new Error('Stored enrichment contributions are unavailable')
        }
        try {
          await publish(contributions, renew)
        } catch (error) {
          if (error instanceof OversizedFusion) {
            // Le même rejeu en quarantaine doit conserver le premier diagnostic.
            const marked = await deposits.updateOne(owned, [
              { $set: { blockage: { $ifNull: ['$blockage', blockage('ready-too-large')] } } },
            ])
            if (!marked.matchedCount) throw new Error('Merger finalization lease was lost')
          }
          throw error
        }
        const result = await deposits.updateOne(owned, [
          {
            $set: {
              status: 'published',
              cleaned: false,
              bodyCleanupAt: afterSeconds(bodyRetentionSeconds),
            },
          },
          { $unset: ['lease', 'progressAt', 'blockage'] },
        ])
        if (result.matchedCount !== 1) throw new Error('Merger finalization lease was lost')
      } finally {
        clearInterval(heartbeat)
        await deposits.updateOne(owned, { $unset: { lease: '' } })
      }
      await cleanPublished(id)
    },
  }

  return {
    ...store,
    async initializeCleanup() {
      await deposits.createIndex(
        { status: 1, progressAt: 1, _id: 1 },
        { partialFilterExpression: { status: 'pending' } },
      )
      await deposits.createIndex(
        { 'blockage.retryAt': 1, 'blockage.since': 1, _id: 1 },
        { partialFilterExpression: { status: 'pending', 'blockage.since': { $exists: true } } },
      )
      await deposits.createIndex({ status: 1, cleaned: 1, bodyCleanupAt: 1, _id: 1 })
    },
    async detectStalls(seconds: number) {
      // Un ancien reçu non daté bénéficie du délai complet à partir de sa découverte.
      const incomplete = {
        status: 'pending' as const,
        blockage: { $exists: false },
        $nor: [completeDepositFilter],
      }
      for (let i = 0; i < cleanupBatchSize; i++) {
        const previous = await deposits.findOneAndUpdate(
          { ...incomplete, progressAt: { $exists: false } },
          { $currentDate: { progressAt: true } },
          { projection: { _id: 1 } },
        )
        if (!previous) break
      }
      let detected = 0
      while (detected < cleanupBatchSize) {
        const delayed = await deposits.findOneAndUpdate(
          {
            ...incomplete,
            progressAt: { $lte: new Date(Date.now() - seconds * 1000) },
            $expr: { $lte: ['$progressAt', afterSeconds(-seconds)] },
          },
          [{ $set: { blockage: blockage('missing-contributions') } }],
          { sort: { progressAt: 1, _id: 1 }, projection: { _id: 1 } },
        )
        if (!delayed) break
        detected++
      }
      return detected
    },
    async reportBlockages(send: (item: Blockage, missing: Enricher[]) => Promise<void>) {
      for (let count = 0; count < cleanupBatchSize; count++) {
        // La réservation expire même après un arrêt brutal ou une confirmation perdue.
        const item = await deposits.findOneAndUpdate(
          {
            status: 'pending',
            'blockage.since': { $exists: true },
            'blockage.reportedAt': { $exists: false },
            $or: [
              { 'blockage.retryAt': { $exists: false } },
              { $expr: { $lte: ['$blockage.retryAt', '$$NOW'] } },
            ],
          },
          [{ $set: { 'blockage.retryAt': afterSeconds(bodyCleanupIntervalSeconds) } }],
          { sort: { 'blockage.retryAt': 1, 'blockage.since': 1, _id: 1 } },
        )
        if (!item?.blockage) break
        await send(
          item.blockage,
          expectedEnrichers.filter((name) => !item.contributions[name]),
        )
        // Une réponse tardive a pu résoudre le blocage pendant la publication.
        await deposits.updateOne(
          { _id: item._id, status: 'pending', 'blockage.eventId': item.blockage.eventId },
          { $currentDate: { 'blockage.reportedAt': true }, $unset: { 'blockage.retryAt': '' } },
        )
      }
    },
    async cleanPublishedBatch() {
      for (let count = 0; count < cleanupBatchSize; count++) {
        if (!(await scheduleLegacyCleanup())) break
      }

      const result = { cleaned: 0, failed: 0 }
      for (let count = 0; count < cleanupBatchSize; count++) {
        const status = await cleanNextPublished()
        if (status === 'empty') break
        result[status]++
      }
      const backlog = await deposits
        .find(
          { ...dueCleanup, bodyCleanupAt: { $lte: new Date() } },
          { projection: { _id: 0, bodyCleanupAt: 1 } },
        )
        .sort({ bodyCleanupAt: 1, _id: 1 })
        .limit(cleanupBacklogLimit + 1)
        .toArray()
      const oldest = backlog[0]?.bodyCleanupAt
      return {
        ...result,
        overdue: Math.min(backlog.length, cleanupBacklogLimit),
        overdueCountCapped: backlog.length > cleanupBacklogLimit,
        oldestOverdueSeconds: oldest ? Math.max(0, Math.floor((Date.now() - +oldest) / 1_000)) : 0,
      }
    },
  }
}
