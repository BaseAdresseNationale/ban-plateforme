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
  lease?: { token: ObjectId; until: Date }
  cleaned?: boolean
  bodyCleanupAt?: Date
  bodyCleanupRetryAt?: Date
}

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

function completeContributions(deposit: Deposit): Record<Enricher, StoredContribution> {
  const entries = expectedEnrichers.map((name) => {
    const contribution = deposit.contributions[name]
    if (!contribution) throw new Error('Missing enrichment contribution')
    return [name, contribution] as const
  })
  return Object.fromEntries(entries) as Record<Enricher, StoredContribution>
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
      if (previous.contributions[enricher]) {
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
        { $set: { [key]: { fileId, digest } } },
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
        const received = completeContributions(claim)
        let contributions: Record<Enricher, Contribution>
        try {
          const entries: [Enricher, Contribution][] = []
          for (const enricher of expectedEnrichers) {
            entries.push([enricher, await readContribution(id, received[enricher])])
          }
          contributions = Object.fromEntries(entries) as Record<Enricher, Contribution>
        } catch {
          throw new Error('Stored enrichment contributions are unavailable')
        }
        await publish(contributions, renew)
        const result = await deposits.updateOne(owned, [
          {
            $set: {
              status: 'published',
              cleaned: false,
              bodyCleanupAt: afterSeconds(bodyRetentionSeconds),
            },
          },
          { $unset: 'lease' },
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
      await deposits.createIndex({ status: 1, cleaned: 1, bodyCleanupAt: 1, _id: 1 })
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
