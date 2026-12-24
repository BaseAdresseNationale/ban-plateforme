import type { Collection, Db, Document, Filter } from 'mongodb'
import { BSON } from 'mongodb'

import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import type { LookupAlias, LookupDocument, LookupManifest } from '@ban/shared-lib'
import { lookupCollections } from '@ban/shared-lib'

import type { ReadyBal } from './contracts.js'
import { InvalidLookupInput, PublicationBusy, hash, record } from './contracts.js'
import type { LookupRequest, LookupStore, LookupVersion, Pointer } from './publisher.js'
import { compareRank } from './publisher.js'

/** Writer-private storage; only the three read collection names are shared with the API. */
export const lookupStorageCollections = {
  ...lookupCollections,
  messages: 'lookupMessages',
  requests: 'lookupRequests',
  sources: 'lookupSources',
  versions: 'lookupVersions',
  counters: 'lookupCounters',
  owners: 'lookupOwners',
} as const

type Request = Omit<LookupRequest, 'generation'> & {
  generation?: number
  canonicalRank?: number
  meta?: ReadyBal['meta']
  enrichment?: ReadyBal['enrichment']
  chunkCount?: number
  rowCount?: number
  sourcesReady?: boolean
}
type Version = LookupVersion & { leaseOwner?: string; leaseUntil?: Date; aliasCount?: number }
type Source = {
  _id: string
  sourceId: string
  index: number
  rows: Record<string, unknown>[]
  contentHash: string
}
type StoredDocument = LookupDocument & { payloadHash: string }
const duplicate = (error: unknown) => record(error) && error.code === 11000
const maxBsonBytes = 16 * 1024 * 1024 - 1024

export const readContexts = async (db: Db, districtId: string) => {
  const primary = { readPreference: 'primary' as const }
  const projection = await db
    .collection<{ _id: string; current?: unknown }>('administrativeContexts')
    .findOne({ _id: districtId }, { ...primary, projection: { lookupRefresh: 0 } })
  const cached = projection
    ? parseAdministrativeContextUpdate(record(projection.current) ? projection.current : projection)
    : null
  if (cached && cached.districtId !== districtId)
    throw new InvalidLookupInput('Inconsistent administrative context district')
  const manifest = await db
    .collection<Pointer>(lookupStorageCollections.manifests)
    .findOne({ _id: districtId }, primary)
  const version = manifest
    ? await db
        .collection<Version>(lookupStorageCollections.versions)
        .findOne({ _id: manifest.versionId }, primary)
    : null
  if (manifest && !version) throw new PublicationBusy()
  const active = version ? parseAdministrativeContextUpdate(version.context) : null
  if (
    active &&
    (active.districtId !== districtId || active.revision !== manifest?.administrativeRevision)
  )
    throw new InvalidLookupInput('Inconsistent active administrative context')
  if (
    cached &&
    active &&
    cached.revision === active.revision &&
    cached.contentHash !== active.contentHash
  )
    throw new InvalidLookupInput('Conflicting administrative revision')
  return { cached, active, unfinished: version?.status === 'prepared' }
}

export const createMongoLookupStore = (
  db: Db,
  options: {
    now?: () => Date
    leaseMs?: number
    bsonLimit?: number
    afterReservation?: (balId: string) => Promise<void>
    afterCleanupStep?: (step: string) => Promise<void>
  } = {},
): LookupStore & { initialize(): Promise<void> } => {
  const now = options.now ?? (() => new Date()),
    leaseMs = options.leaseMs ?? 60_000,
    bsonLimit = options.bsonLimit ?? maxBsonBytes
  const collection = <T extends Document>(name: string) =>
    db.collection<T>(name, {
      readPreference: 'primary',
      writeConcern: { w: 'majority' },
      ignoreUndefined: true,
    })
  const messages = collection<{
    _id: string
    inputHash: string
    districtIds: string[]
    generation: number
  }>(lookupStorageCollections.messages)
  const requests = collection<Request>(lookupStorageCollections.requests)
  const manifests = collection<Pointer>(lookupStorageCollections.manifests)
  const ownership = collection<{ _id: string; generation: number; districtId: string }>(
    lookupStorageCollections.owners,
  )
  const versions = collection<Version>(lookupStorageCollections.versions)
  const documents = collection<StoredDocument>(lookupStorageCollections.documents)
  const aliases = collection<LookupAlias & { canonicalRank?: number }>(
    lookupStorageCollections.aliases,
  )
  const sources = collection<Source>(lookupStorageCollections.sources)
  const counters = collection<{
    _id: string
    value: number
    pending?: { id: string; inputHash: string; districtIds: string[]; generation: number }
  }>(lookupStorageCollections.counters)
  const assertSize = (document: Document) => {
    if (BSON.calculateObjectSize(document) > bsonLimit)
      throw new InvalidLookupInput('Prepared lookup document exceeds the BSON size limit')
  }
  const renew = async (version: LookupVersion, owner: string) => {
    const result = await versions.updateOne(
      { _id: version._id, status: 'preparing', leaseOwner: owner },
      { $set: { leaseUntil: new Date(now().getTime() + leaseMs) } },
    )
    if (result.matchedCount !== 1) throw new PublicationBusy()
  }
  const immutable = async <T extends Document>(
    collection: Collection<T>,
    document: T,
    digest?: string,
  ) => {
    const filter = { _id: document._id, ...(digest ? { payloadHash: digest } : {}) } as Filter<T>
    await collection.updateOne(filter, { $setOnInsert: document }, { upsert: true })
  }
  // Only a switched manifest can confer ownership. A second publisher must
  // complete this step before replacing the pointer, even after a crash.
  const recordOwners = async (versionId: string) => {
    const active = await versions.findOne({ _id: versionId, canonical: true, status: 'prepared' })
    if (!active) return
    const { districtId, generation } = active
    const objects = await aliases
      .find(
        { versionId, kind: { $ne: 'district' }, canonicalRank: generation },
        { projection: { _id: 0, kind: 1, alias: 1 } },
      )
      .toArray()
    for (let offset = 0; offset < objects.length; offset += 500) {
      await ownership.bulkWrite(
        objects.slice(offset, offset + 500).map(({ kind, alias }) => ({
          updateOne: {
            filter: { _id: `${kind}:${alias}` },
            update: [
              {
                $set: {
                  districtId: {
                    $cond: [
                      { $gt: [generation, { $ifNull: ['$generation', 0] }] },
                      districtId,
                      '$districtId',
                    ],
                  },
                  generation: { $max: [generation, '$generation'] },
                },
              },
            ],
            upsert: true,
          },
        })),
      )
    }
  }
  return {
    async withdrawn(keys, districtId, generation) {
      const removed = new Set<string>()
      for (let i = 0; i < keys.length; i += 500) {
        const newer = ownership.find({
          _id: { $in: keys.slice(i, i + 500) },
          districtId: { $ne: districtId },
          generation: { $gt: generation },
        })
        for await (const entry of newer) removed.add(entry._id)
      }
      return removed
    },
    async staleDistricts(keys) {
      const affected = new Set<string>()
      for (let i = 0; i < keys.length; i += 500) {
        const batch = keys.slice(i, i + 500)
        const owners = new Map(
          (await ownership.find({ _id: { $in: batch } }).toArray()).map((o) => [o._id, o]),
        )
        const candidates = aliases.find({
          alias: { $in: batch.map((key) => key.split(':')[1]) },
          canonicalRank: { $exists: true },
        })
        for await (const candidate of candidates) {
          const { kind, districtId, alias, canonicalRank, versionId, documentId } = candidate
          const key = `${kind}:${alias}`
          const owner = owners.get(key)
          if (
            !owner ||
            !canonicalRank ||
            documentId !== `${versionId}:${key}` ||
            owner.districtId === districtId ||
            owner.generation <= canonicalRank ||
            affected.has(districtId)
          )
            continue
          // A concurrent administrative refresh may have changed the pointer
          // while keeping the same BAL. Rebuild from the current source.
          if (await manifests.findOne({ _id: districtId, generation: canonicalRank }))
            affected.add(districtId)
        }
      }
      return [...affected]
    },
    async initialize() {
      await Promise.all([
        requests.createIndex({ sourceId: 1 }, { unique: true }),
        versions.createIndex({ districtId: 1, status: 1 }),
        documents.createIndex({ versionId: 1 }),
        aliases.createIndex({ alias: 1 }),
        aliases.createIndex({ versionId: 1 }),
        sources.createIndex({ sourceId: 1, index: 1 }, { unique: true }),
      ])
    },
    async reserveMessage(id, inputHash, districtIds, canonicalRank) {
      const request = { _id: id, inputHash, districtIds, generation: canonicalRank ?? 1 }
      assertSize(request)
      if (canonicalRank !== undefined) {
        try {
          await messages.insertOne(request)
        } catch (error) {
          if (!duplicate(error)) throw error
          const previous = await messages.findOne({ _id: id })
          if (
            previous?.inputHash !== inputHash ||
            previous.generation !== canonicalRank ||
            hash(previous.districtIds) !== hash(districtIds)
          ) {
            throw new InvalidLookupInput(
              'BAL identifier was reused with a different payload or rank',
            )
          }
        }
        return
      }
      try {
        await counters.insertOne({ _id: 'global', value: 0 })
      } catch (error) {
        if (!duplicate(error)) throw error
      }
      for (let attempt = 0; attempt < 100; attempt++) {
        // First durable acceptance is this global pending slot, never a message without its order.
        const counter = await counters.findOne({ _id: 'global' })
        const existing = await messages.findOne({ _id: id })
        if (existing) {
          if (existing.inputHash !== inputHash || hash(existing.districtIds) !== hash(districtIds))
            throw new InvalidLookupInput('BAL identifier was reused with a different payload')
          return
        }
        if (!counter) throw new PublicationBusy()
        if (counter.pending) {
          const pending = counter.pending,
            message = {
              _id: pending.id,
              inputHash: pending.inputHash,
              districtIds: pending.districtIds,
              generation: pending.generation,
            }
          try {
            await messages.updateOne(
              { _id: pending.id, inputHash: pending.inputHash, generation: pending.generation },
              { $setOnInsert: message },
              { upsert: true },
            )
          } catch (error) {
            if (duplicate(error))
              throw new InvalidLookupInput('Inconsistent global BAL reservation')
            throw error
          }
          await counters.updateOne(
            { _id: 'global', 'pending.id': pending.id, 'pending.generation': pending.generation },
            { $unset: { pending: '' } },
          )
          continue
        }
        if (!Number.isSafeInteger(counter.value) || !Number.isSafeInteger(counter.value + 1))
          throw new Error('Lookup generation exhausted')
        const allocated = await counters.findOneAndUpdate(
          { _id: 'global', value: counter.value, pending: { $exists: false } },
          [
            {
              $set: {
                value: { $add: ['$value', 1] },
                pending: {
                  id: { $literal: id },
                  inputHash: { $literal: inputHash },
                  districtIds: { $literal: districtIds },
                  generation: { $add: ['$value', 1] },
                },
              },
            },
          ],
          { returnDocument: 'after' },
        )
        if (allocated) await options.afterReservation?.(id)
      }
      throw new PublicationBusy()
    },
    async reserve(districtId, balId, inputHash) {
      const message = await messages.findOne({ _id: balId })
      if (
        !message ||
        !Number.isSafeInteger(message.generation) ||
        !message.districtIds.includes(districtId)
      )
        throw new PublicationBusy()
      const requestId = hash({ districtId, balId }),
        sourceId = hash({ districtId, balId, inputHash })
      const request: Request = {
        _id: requestId,
        districtId,
        balId,
        inputHash,
        sourceId,
        generation: message.generation,
      }
      try {
        await requests.insertOne(request)
      } catch (error) {
        if (!duplicate(error)) throw error
      }
      const existing = await requests.findOne({ _id: requestId })
      if (
        !existing ||
        existing.inputHash !== inputHash ||
        existing.generation !== message.generation ||
        existing.districtId !== districtId
      )
        throw new InvalidLookupInput('BAL partition was reused with a different payload')
      return existing as LookupRequest
    },
    manifest: (districtId) => manifests.findOne({ _id: districtId }),
    async context(districtId) {
      const { cached, active } = await readContexts(db, districtId)
      return !active ? cached : !cached || active.revision > cached.revision ? active : cached
    },
    async saveSource(request, bal) {
      const existing = await requests.findOne({ _id: request._id })
      if (existing?.sourcesReady) return
      assertSize({ ...request, meta: bal.meta, enrichment: bal.enrichment })
      const chunks: Record<string, unknown>[][] = []
      let chunk: Record<string, unknown>[] = [],
        size = 0
      for (const row of bal.rows) {
        const rowSize = BSON.calculateObjectSize(row)
        if (rowSize > bsonLimit - 1024)
          throw new InvalidLookupInput('One source row exceeds the BSON size limit')
        if (chunk.length && size + rowSize > Math.min(4 * 1024 * 1024, bsonLimit - 1024)) {
          chunks.push(chunk)
          chunk = []
          size = 0
        }
        chunk.push(row)
        size += rowSize
      }
      if (chunk.length) chunks.push(chunk)
      for (const [index, rows] of chunks.entries()) {
        const entry: Source = {
          _id: `${request.sourceId}:${index}`,
          sourceId: request.sourceId,
          index,
          rows,
          contentHash: hash(rows),
        }
        assertSize(entry)
        await sources.updateOne(
          { _id: entry._id, contentHash: entry.contentHash },
          { $setOnInsert: entry },
          { upsert: true },
        )
      }
      await requests.updateOne(
        { _id: request._id, inputHash: request.inputHash },
        {
          $set: {
            meta: bal.meta,
            canonicalRank: bal.canonicalRank,
            enrichment: bal.enrichment,
            chunkCount: chunks.length,
            rowCount: bal.rows.length,
            sourcesReady: true,
          },
        },
      )
    },
    async loadSource(sourceId) {
      const request = await requests.findOne({ sourceId, sourcesReady: true })
      if (!request?.meta || !request.enrichment) throw new PublicationBusy()
      const chunks = await sources.find({ sourceId }).sort({ index: 1 }).toArray()
      if (
        chunks.length !== request.chunkCount ||
        chunks.some(
          (chunk, index) => chunk.index !== index || hash(chunk.rows) !== chunk.contentHash,
        )
      )
        throw new PublicationBusy()
      const rows = chunks.flatMap((chunk) => chunk.rows)
      if (rows.length !== request.rowCount) throw new PublicationBusy()
      return {
        id: request.balId,
        rows,
        meta: request.meta,
        enrichment: request.enrichment,
        ...(request.canonicalRank && { canonicalRank: request.canonicalRank }),
      }
    },
    async claim(version, owner) {
      const leaseUntil = new Date(now().getTime() + leaseMs)
      try {
        await versions.insertOne({ ...version, leaseOwner: owner, leaseUntil })
        return version
      } catch (error) {
        if (!duplicate(error)) throw error
      }
      const existing = await versions.findOne({ _id: version._id })
      if (!existing || existing.administrativeHash !== version.administrativeHash)
        throw new InvalidLookupInput('Conflicting lookup version')
      if (existing.status !== 'preparing' && existing.status !== 'failed') return existing
      const claimed = await versions.findOneAndUpdate(
        {
          _id: version._id,
          $or: [{ status: 'failed' }, { status: 'preparing', leaseUntil: { $lte: now() } }],
        },
        { $set: { status: 'preparing', leaseOwner: owner, leaseUntil } },
        { returnDocument: 'after' },
      )
      if (!claimed) throw new PublicationBusy()
      return claimed
    },
    async write(version, prepared, owner) {
      const entries: StoredDocument[] = prepared.map((item) => ({
        _id: `${version._id}:${item.kind}:${item.banId}`,
        schemaVersion: 1,
        districtId: version.districtId,
        versionId: version._id,
        kind: item.kind,
        banId: item.banId,
        legacyDeprecatedId: item.legacyDeprecatedId,
        payload: item.payload,
        payloadHash: hash(item.payload),
      }))
      const aliasEntries: LookupAlias[] = [],
        owners = new Map<string, string>()
      for (const entry of entries) {
        assertSize(entry)
        for (const alias of new Set([
          entry.banId,
          entry.legacyDeprecatedId,
          ...(entry.kind === 'district' && typeof entry.payload.codeCommune === 'string'
            ? [entry.payload.codeCommune]
            : []),
        ])) {
          if (owners.has(alias) && owners.get(alias) !== entry._id)
            throw new InvalidLookupInput('Ambiguous alias within one prepared version')
          owners.set(alias, entry._id)
          aliasEntries.push({
            _id: `${version._id}:${hash(alias)}`,
            ...(version.canonical &&
              alias === entry.banId && { canonicalRank: version.generation }),
            alias,
            districtId: version.districtId,
            versionId: version._id,
            documentId: entry._id,
            kind: entry.kind,
          })
        }
      }
      for (let offset = 0; offset < entries.length; offset += 100) {
        await renew(version, owner)
        const batch = entries.slice(offset, offset + 100)
        await Promise.all(batch.map((entry) => immutable(documents, entry, entry.payloadHash)))
      }
      for (let offset = 0; offset < aliasEntries.length; offset += 200) {
        await renew(version, owner)
        await Promise.all(
          aliasEntries.slice(offset, offset + 200).map((entry) => immutable(aliases, entry)),
        )
      }
      await versions.updateOne(
        { _id: version._id, status: 'preparing', leaseOwner: owner },
        { $set: { aliasCount: aliasEntries.length } },
      )
    },
    async prepared(version, owner, count) {
      const current = await versions.findOne({
        _id: version._id,
        status: 'preparing',
        leaseOwner: owner,
      })
      if (
        !current ||
        (await documents.countDocuments({ versionId: version._id })) !== count ||
        (await aliases.countDocuments({ versionId: version._id })) !== current.aliasCount
      )
        throw new PublicationBusy()
      const result = await versions.updateOne(
        { _id: version._id, status: 'preparing', leaseOwner: owner },
        {
          $set: { status: 'prepared', documentCount: count },
          $unset: { leaseOwner: '', leaseUntil: '' },
        },
      )
      if (result.matchedCount !== 1) throw new PublicationBusy()
    },
    async publish(version, expectedVersion) {
      const prepared = await versions.findOne({
        _id: version._id,
        status: { $in: ['prepared', 'published'] },
      })
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await manifests.findOne({ _id: version.districtId })
        if (current?.versionId === version._id) return 'duplicate'
        if (expectedVersion && current?.versionId !== expectedVersion) return 'changed'
        if (
          current?.generation === version.generation &&
          (current.withdrawnCount ?? 0) > (version.withdrawnCount ?? 0)
        )
          return 'changed'
        if (current && compareRank(current, version) >= 0) return 'superseded'
        // A winning transfer may already have cleaned this prepared refresh.
        // Recheck the pointer before treating missing preparation as a failure.
        if (!prepared?.documentCount) throw new PublicationBusy()
        if (current && current.administrativeRevision > version.administrativeRevision)
          return 'changed'
        const next: Pointer = {
          _id: version.districtId,
          schemaVersion: 1,
          versionId: version._id,
          sourceId: version.sourceId,
          generation: version.generation,
          withdrawnCount: version.withdrawnCount,
          administrativeRevision: version.administrativeRevision,
          publishedAt: now(),
          documentCount: prepared.documentCount,
        }
        if (!current) {
          try {
            await manifests.insertOne(next)
            return 'published'
          } catch (error) {
            if (!duplicate(error)) throw error
          }
        } else {
          await recordOwners(current.versionId)
          const result = await manifests.replaceOne(
            { _id: current._id, versionId: current.versionId },
            next,
          )
          if (result.matchedCount === 1) return 'published'
        }
      }
      throw new PublicationBusy()
    },
    async finish(version, status) {
      if (status === 'published') await recordOwners(version._id)
      await versions.updateOne(
        { _id: version._id, status: { $in: ['prepared', 'published'] } },
        { $set: { status } },
      )
    },
    async fail(version, owner) {
      await versions.updateOne(
        { _id: version._id, status: 'preparing', leaseOwner: owner },
        { $set: { status: 'failed' }, $unset: { leaseOwner: '', leaseUntil: '' } },
      )
    },
    async cleanup(districtId) {
      let count = 0
      const current = await manifests.findOne({ _id: districtId })
      if (!current) return count
      const purgeSource = async (sourceId: string, generation: number, active: LookupManifest) => {
        if (sourceId === active.sourceId || generation >= active.generation) return
        const referenced = await versions.countDocuments({
          sourceId,
          status: { $nin: ['deleted', 'deleting', 'superseded'] },
        })
        if (referenced) return
        await sources.deleteMany({ sourceId })
        await options.afterCleanupStep?.('sources-deleted')
        await requests.updateOne({ sourceId }, { $set: { sourcesReady: false } })
        await options.afterCleanupStep?.('request-flag-updated')
      }
      const candidates = await versions.find({ districtId }).toArray()
      for (const candidate of candidates) {
        if (candidate._id === current.versionId || compareRank(candidate, current) >= 0) continue
        const expired =
          candidate.status === 'preparing' && candidate.leaseUntil && candidate.leaseUntil <= now()
        if (candidate.status === 'preparing' && !expired) continue
        const tombstone = candidate.status === 'deleted'
        if (!tombstone) {
          const claimed = await versions.findOneAndUpdate(
            {
              _id: candidate._id,
              status: candidate.status,
              ...(expired ? { leaseUntil: { $lte: now() } } : {}),
            },
            { $set: { status: 'deleting' } },
            { returnDocument: 'after' },
          )
          if (!claimed) continue
        }
        const latest = await manifests.findOne({ _id: districtId })
        if (!latest || latest.versionId === candidate._id || compareRank(candidate, latest) >= 0) {
          if (!tombstone)
            await versions.updateOne(
              { _id: candidate._id, status: 'deleting' },
              { $set: { status: candidate.status } },
            )
          continue
        }
        await documents.deleteMany({ versionId: candidate._id })
        await options.afterCleanupStep?.('documents-deleted')
        await aliases.deleteMany({ versionId: candidate._id })
        await options.afterCleanupStep?.('aliases-deleted')
        await purgeSource(candidate.sourceId, candidate.generation, latest)
        if (!tombstone) {
          const deleted = await versions.updateOne(
            { _id: candidate._id, status: 'deleting' },
            { $set: { status: 'deleted' }, $unset: { leaseOwner: '', leaseUntil: '' } },
          )
          count += deleted.matchedCount
        }
      }
      const latest = await manifests.findOne({ _id: districtId })
      if (!latest) return count
      // A late saveSource may have no version yet; repeated sweeps close that window eventually.
      const obsolete = await requests
        .find({ districtId, generation: { $lt: latest.generation } })
        .toArray()
      for (const request of obsolete)
        await purgeSource(request.sourceId, request.generation ?? 0, latest)
      return count
    },
  }
}
