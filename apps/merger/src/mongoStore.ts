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
}

const publicationLeaseSeconds = 30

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
  const { beautifier, 'target-key': targetKey, 'old-district': oldDistrict } = deposit.contributions
  if (!beautifier || !targetKey || !oldDistrict) throw new Error('Missing enrichment contribution')
  return { beautifier, 'target-key': targetKey, 'old-district': oldDistrict }
}

function duplicateKey(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
}

export function createMongoMergerStore(db: Db): MergerStore {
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

  async function cleanPublished(deposit: Deposit) {
    if (deposit.cleaned) return
    try {
      const contributions = completeContributions(deposit)
      for (const enricher of expectedEnrichers) {
        await removeFile(contributions[enricher].fileId)
      }
      await deposits.updateOne(
        { _id: deposit._id, status: 'published' },
        { $set: { cleaned: true } },
      )
    } catch {
      console.error('[merger] Nettoyage des contributions différé')
    }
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
    return {
      token,
      until: {
        $dateAdd: { startDate: '$$NOW', unit: 'second', amount: publicationLeaseSeconds },
      },
    }
  }

  return {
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
        if (result.status === 'published') await cleanPublished(previous)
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
      if (result.status === 'published') await cleanPublished(deposit)
      return result
    },

    async finalize(id, publish) {
      const token = new ObjectId()
      const owned = { _id: id, status: 'pending' as const, 'lease.token': token }
      const claim = await deposits.findOneAndUpdate(
        {
          _id: id,
          status: 'pending',
          'contributions.beautifier': { $exists: true },
          'contributions.target-key': { $exists: true },
          'contributions.old-district': { $exists: true },
          $or: [{ lease: { $exists: false } }, { $expr: { $lte: ['$lease.until', '$$NOW'] } }],
        },
        [{ $set: { lease: lease(token) } }],
        { returnDocument: 'after' },
      )
      if (!claim) {
        const previous = await loadDeposit(id)
        if (previous.status === 'published') {
          await cleanPublished(previous)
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
          contributions = {
            beautifier: await readContribution(id, received.beautifier),
            'target-key': await readContribution(id, received['target-key']),
            'old-district': await readContribution(id, received['old-district']),
          }
        } catch {
          throw new Error('Stored enrichment contributions are unavailable')
        }
        await publish(contributions, renew)
        const result = await deposits.updateOne(owned, {
          $set: { status: 'published' },
          $unset: { lease: '' },
        })
        if (result.matchedCount !== 1) throw new Error('Merger finalization lease was lost')
      } finally {
        clearInterval(heartbeat)
        await deposits.updateOne(owned, { $unset: { lease: '' } })
      }
      await cleanPublished(claim)
    },
  }
}
