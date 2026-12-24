import { BSON, type Db, type Document } from 'mongodb'

import { type Deposit, fingerprint } from './deposit.js'
import { PermanentWriterError } from './errors.js'
import { type BanObjects, type MongoKind, projectMongoObjects } from './mongoDocuments.js'

export const publicationCollections = {
  manifests: 'balPublicationManifests',
  versions: 'balPublicationVersions',
  documents: 'balPublicationDocuments',
} as const

export interface PublicationVersion {
  _id: string
  partition: string
  owner?: string
  depositId: string
  fingerprint: string
  rank: string
  state: 'preparing' | 'prepared' | 'deleting' | 'deleted'
  storedAt: string
  count?: number
  digest?: string
}
export interface PublicationManifest {
  _id: string
  owner?: string
  retiredBy?: string
  version: string
  rank: string
  count: number
  digest: string
}
export interface PublicationDocument {
  _id: string
  version: string
  kind: MongoKind
  payload: Document
  digest: string
}
export type PublicationReceipt = Pick<
  Deposit,
  'id' | 'fingerprint' | 'rank' | 'postgres_done' | 'with_ids'
>

const duplicate = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 11000
// Le rang du retrait ne concerne que la commune partie sous un autre code.
function blockingRank(current: PublicationManifest, owner?: string) {
  return BigInt(current.owner === owner ? (current.retiredBy ?? current.rank) : current.rank)
}

const maxBsonBytes = 16 * 1024 * 1024
function assertSize(document: Document) {
  if (BSON.calculateObjectSize(document) > maxBsonBytes) {
    throw new PermanentWriterError('Document de publication supérieur à la limite BSON')
  }
}
const digestDocuments = (documents: PublicationDocument[]) =>
  fingerprint(
    documents
      .map((document) => [document._id, document.kind, fingerprint(document.payload)])
      .sort(([a], [b]) => {
        if (a === b) return 0
        return a < b ? -1 : 1
      }),
  )

/** Stockage de projections : ni source BAL, ni compteur d'ordre MongoDB. */
export function createMongoPublication(db: Db) {
  const options = {
    readPreference: 'primary' as const,
    writeConcern: { w: 'majority' as const, j: true },
    ignoreUndefined: true,
  }
  const manifests = db.collection<PublicationManifest>(publicationCollections.manifests, options)
  const versions = db.collection<PublicationVersion>(publicationCollections.versions, options)
  const documents = db.collection<PublicationDocument>(publicationCollections.documents, options)
  const rawManifest = (partition: string) => manifests.findOne({ _id: partition.trim() })
  const peers = (owner: string) =>
    manifests.find({ owner, retiredBy: { $exists: false } }).toArray()

  async function manifest(partition: string) {
    const current = await rawManifest(partition)
    if (!current || current.retiredBy) return null
    // Même si le processus s'arrête juste après la bascule, un seul code est visible.
    if (
      current.owner &&
      (await peers(current.owner)).some((other) => BigInt(other.rank) > BigInt(current.rank))
    )
      return null
    return current
  }

  async function retirePrevious(next: PublicationManifest) {
    if (!next.owner) return
    for (const previous of await peers(next.owner)) {
      if (BigInt(previous.rank) >= BigInt(next.rank)) continue
      await manifests.updateOne(
        {
          _id: previous._id,
          version: previous.version,
          owner: next.owner,
          retiredBy: { $exists: false },
        },
        { $set: { retiredBy: next.rank } },
      )
    }
  }
  const storedDocuments = (version: string) => documents.find({ version }).toArray()

  async function prepare(
    codeInsee: string,
    receipt: PublicationReceipt,
    objects: BanObjects,
    withIds: boolean,
  ) {
    const partition = codeInsee.trim()
    if (!partition) throw new PermanentWriterError('Code INSEE manquant')
    if (!receipt.postgres_done || receipt.with_ids !== withIds) {
      throw new PermanentWriterError('Décision canonique de persistance manquante')
    }
    if (!/^[1-9]\d*$/.test(receipt.rank)) throw new PermanentWriterError('Rang de dépôt invalide')
    const id = fingerprint({ partition, id: receipt.id, fingerprint: receipt.fingerprint })
    // Une BAL en repli n'a pas d'identité communale stable.
    const districts = withIds
      ? Object.entries(objects.districts).filter(
          ([, district]) => (district.meta.insee as { cog: string }).cog.trim() === partition,
        )
      : []
    const proposed: PublicationVersion = {
      ...(districts.length === 1 && { owner: fingerprint(districts[0][0]) }),
      _id: id,
      partition,
      depositId: receipt.id,
      fingerprint: receipt.fingerprint,
      rank: receipt.rank,
      state: 'preparing',
      storedAt: new Date().toISOString(),
    }
    assertSize(proposed)
    try {
      await versions.insertOne(proposed)
    } catch (error) {
      if (!duplicate(error)) throw error
    }
    const version = await versions.findOne({ _id: id })
    if (
      !version ||
      version.partition !== partition ||
      version.rank !== receipt.rank ||
      version.fingerprint !== receipt.fingerprint
    )
      throw new PermanentWriterError('Version de publication incohérente')
    if (version.state === 'deleted' || version.state === 'deleting') {
      throw new PermanentWriterError('Version de publication obsolète')
    }
    const projection = projectMongoObjects(objects, withIds, version.storedAt)
    const entries: PublicationDocument[] = []
    for (const kind of Object.keys(projection) as MongoKind[]) {
      for (const [key, payload] of projection[kind]) {
        if ((payload.meta as { insee?: { cog?: string } }).insee?.cog !== partition) continue
        const entry = {
          _id: fingerprint({ version: id, kind, key }),
          version: id,
          kind,
          payload,
          digest: fingerprint(payload),
        }
        assertSize(entry)
        entries.push(entry)
      }
    }
    const digest = digestDocuments(entries)
    if (version.state === 'prepared') {
      if (version.count !== entries.length || version.digest !== digest) {
        throw new PermanentWriterError('Projection différente pour une même version')
      }
      return version
    }
    for (const entry of entries) {
      // Une reprise ne modifie aucun document déjà préparé.
      try {
        await documents.updateOne(
          { _id: entry._id, digest: entry.digest },
          { $setOnInsert: entry },
          { upsert: true },
        )
      } catch (error) {
        if (!duplicate(error)) throw error
        const existing = await documents.findOne({ _id: entry._id })
        if (existing?.digest !== entry.digest || fingerprint(existing.payload) !== entry.digest) {
          throw new PermanentWriterError('Document de version contradictoire')
        }
      }
    }
    const stored = await storedDocuments(id)
    if (stored.length !== entries.length || digestDocuments(stored) !== digest) {
      throw new Error('Préparation MongoDB incomplète')
    }
    const complete = await versions.updateOne(
      { _id: id, state: 'preparing' },
      { $set: { state: 'prepared', count: entries.length, digest } },
    )
    if (complete.matchedCount !== 1) {
      const concurrent = await versions.findOne({
        _id: id,
        state: 'prepared',
        digest,
        count: entries.length,
      })
      if (!concurrent) throw new Error('Préparation MongoDB interrompue')
    }
    return { ...version, state: 'prepared' as const, count: entries.length, digest }
  }

  async function activate(version: PublicationVersion): Promise<'activated' | 'duplicate'> {
    const complete = await versions.findOne({ _id: version._id, state: 'prepared' })
    if (!complete || complete.count === undefined || !complete.digest)
      throw new Error('Version MongoDB incomplète')
    const { owner } = complete
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await rawManifest(complete.partition)
      if (owner && (await peers(owner)).some((other) => BigInt(other.rank) > BigInt(complete.rank)))
        throw new PermanentWriterError('Publication dépassée par un dépôt plus récent')
      if (current?.version === complete._id && !current.retiredBy) {
        await retirePrevious(current)
        return 'duplicate'
      }
      if (current && blockingRank(current, owner) >= BigInt(complete.rank)) {
        throw new PermanentWriterError('Publication dépassée par un dépôt plus récent')
      }
      const next: PublicationManifest = {
        _id: complete.partition,
        ...(owner && { owner }),
        version: complete._id,
        rank: complete.rank,
        count: complete.count,
        digest: complete.digest,
      }
      if (!current) {
        try {
          await manifests.insertOne(next)
        } catch (error) {
          if (!duplicate(error)) throw error
          continue
        }
      } else {
        // Avant de perdre le lien avec le titulaire sortant, terminer ses retraits
        // interrompus. Sinon son ancien code pourrait redevenir visible.
        if (current.owner && current.owner !== owner) await retirePrevious(current)
        const changed = await manifests.replaceOne(
          {
            _id: current._id,
            version: current.version,
            retiredBy: current.retiredBy ?? { $exists: false },
          },
          next,
        )
        if (changed.matchedCount !== 1) continue
      }
      await retirePrevious(next)
      return 'activated'
    }
    throw new Error('Publication MongoDB concurrente')
  }

  async function readActive(partition: string) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const active = await manifest(partition)
      if (!active) return null
      const entries = await storedDocuments(active.version)
      if (entries.length === active.count && digestDocuments(entries) === active.digest) {
        const payloads: Record<MongoKind, Document[]> = {
          districts: [],
          commonToponyms: [],
          addresses: [],
        }
        for (const entry of entries) payloads[entry.kind].push(entry.payload)
        // Résultat matérialisé : aucun curseur ne survit à la vérification.
        return { manifest: active, ...payloads }
      }
      const latest = await manifest(partition)
      if (latest?.version === active.version) throw new Error('Publication active incohérente')
      // Un nettoyage a pu interrompre le curseur de l'ancienne version : relire la nouvelle.
    }
    throw new Error('Lecture MongoDB interrompue par des publications concurrentes')
  }

  async function cleanup(codeInsee: string) {
    const partition = codeInsee.trim()
    const active = await rawManifest(partition)
    if (!active) return 0
    const candidates = await versions
      .find({ partition, state: { $in: ['prepared', 'deleting', 'deleted'] } })
      .toArray()
    let removed = 0
    for (const candidate of candidates) {
      if (
        (!active.retiredBy && candidate._id === active.version) ||
        BigInt(candidate.rank) >= blockingRank(active, candidate.owner)
      )
        continue
      if (candidate.state !== 'deleted') {
        const claimed = await versions.updateOne(
          { _id: candidate._id, state: { $in: ['prepared', 'deleting'] } },
          { $set: { state: 'deleting' } },
        )
        if (claimed.matchedCount !== 1) continue
      }
      // Le rang du manifeste ne peut que croître ; ce candidat ne peut plus devenir actif.
      const result = await documents.deleteMany({ version: candidate._id })
      removed += result.deletedCount
      await versions.updateOne({ _id: candidate._id }, { $set: { state: 'deleted' } })
      // Les tombstones restent balayés : une écriture tardive concurrente sera aussi nettoyée.
    }
    return removed
  }

  return {
    async initialize() {
      await manifests.createIndex({ owner: 1 }, { sparse: true })
      await documents.createIndex({ version: 1 })
      await versions.createIndex({ partition: 1, state: 1 })
    },
    manifest,
    hasManifest: async (code: string) => Boolean(await rawManifest(code)),
    prepare,
    activate,
    readActive,
    cleanup,
    async publish(receipt: PublicationReceipt, objects: BanObjects, withIds: boolean) {
      const partitions = new Set(
        Object.values(objects.districts).map((district) =>
          (district.meta.insee as { cog: string }).cog.trim(),
        ),
      )
      for (const partition of partitions) {
        const active = await manifest(partition)
        const id = fingerprint({ partition, id: receipt.id, fingerprint: receipt.fingerprint })
        // Reconnaissance d'une bascule déjà réussie, avant tout nouveau document.
        if (active?.version === id) {
          await retirePrevious(active)
          continue
        }
        await activate(await prepare(partition, receipt, objects, withIds))
      }
    },
  }
}
