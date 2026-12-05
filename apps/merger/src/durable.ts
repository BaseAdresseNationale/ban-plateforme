import type { Db, Document } from 'mongodb'
import { BSON } from 'mongodb'

import { InvalidEnrichment, hash, record } from '@ban/shared-lib'

import type { EnrichedBal, Enricher, EnrichmentStore } from './merge.js'
import { contributionHash, contributionRows, metadataHash } from './merge.js'

type Job = {
  _id: string
  sourceHash: string
  metaHash: string
  meta: Record<string, unknown>
  status: 'pending' | 'publishing' | 'published'
  leaseOwner?: string
  leaseUntil?: Date
}
type Chunk = {
  _id: string
  balId: string
  service: Enricher
  index: number
  rows: EnrichedBal['rows']
  contentHash: string
}
type Completion = {
  _id: string
  balId: string
  service: Enricher
  contentHash: string
  chunkCount: number
  rowCount: number
}
const duplicate = (error: unknown) => record(error) && error.code === 11000
export const createMongoEnrichmentStore = (
  db: Db,
  options: { now?: () => Date; leaseMs?: number; bsonLimit?: number } = {},
): EnrichmentStore & { initialize(): Promise<void> } => {
  const collection = <T extends Document>(name: string) =>
    db.collection<T>(name, {
      readPreference: 'primary',
      writeConcern: { w: 'majority' },
      ignoreUndefined: true,
    })
  const jobs = collection<Job>('enrichmentJobs'),
    chunks = collection<Chunk>('enrichmentChunks'),
    completed = collection<Completion>('enrichmentCompletions')
  const now = options.now ?? (() => new Date()),
    leaseMs = options.leaseMs ?? 60_000,
    bsonLimit = options.bsonLimit ?? 16 * 1024 * 1024 - 1024
  return {
    async initialize() {
      await Promise.all([
        chunks.createIndex({ balId: 1, service: 1, index: 1 }, { unique: true }),
        completed.createIndex({ balId: 1, service: 1 }, { unique: true }),
      ])
    },
    async put(input, service) {
      const source = String(input.meta.enrichmentSourceHash),
        metaHash = metadataHash(input.meta)
      try {
        await jobs.updateOne(
          { _id: input.id, sourceHash: source, metaHash },
          {
            $setOnInsert: {
              _id: input.id,
              sourceHash: source,
              metaHash,
              meta: input.meta,
              status: 'pending',
            },
          },
          { upsert: true },
        )
        const digest = contributionHash(input, service)
        const previous = await completed.findOne({ _id: `${input.id}:${service}` })
        if (previous) {
          if (previous.contentHash !== digest) throw new InvalidEnrichment()
          return
        }
        const groups: EnrichedBal['rows'][] = []
        let rows: EnrichedBal['rows'] = [],
          size = 0
        for (const row of contributionRows(input, service)) {
          const bytes = BSON.calculateObjectSize(row)
          if (bytes > bsonLimit - 1024) throw new InvalidEnrichment()
          if (rows.length && size + bytes > Math.min(4 * 1024 * 1024, bsonLimit - 1024)) {
            groups.push(rows)
            rows = []
            size = 0
          }
          rows.push(row)
          size += bytes
        }
        if (rows.length) groups.push(rows)
        for (const [index, rows] of groups.entries()) {
          const chunk: Chunk = {
            _id: `${input.id}:${service}:${index}`,
            balId: input.id,
            service,
            index,
            rows,
            contentHash: hash(rows),
          }
          if (BSON.calculateObjectSize(chunk) > bsonLimit) throw new InvalidEnrichment()
          await chunks.updateOne(
            { _id: chunk._id, contentHash: chunk.contentHash },
            { $setOnInsert: chunk },
            { upsert: true },
          )
        }
        await completed.updateOne(
          { _id: `${input.id}:${service}`, contentHash: digest },
          {
            $setOnInsert: {
              _id: `${input.id}:${service}`,
              balId: input.id,
              service,
              contentHash: digest,
              chunkCount: groups.length,
              rowCount: input.rows.length,
            },
          },
          { upsert: true },
        )
      } catch (error) {
        if (duplicate(error)) throw new InvalidEnrichment()
        throw error
      }
    },
    async contributions(id) {
      const job = await jobs.findOne({ _id: id })
      if (!job) throw new Error('Missing enrichment job')
      const contributions = []
      for (const completion of await completed.find({ balId: id }).toArray()) {
        const groups = await chunks
          .find({ balId: id, service: completion.service })
          .sort({ index: 1 })
          .toArray()
        if (
          groups.length !== completion.chunkCount ||
          groups.some(
            (group, index) => group.index !== index || hash(group.rows) !== group.contentHash,
          )
        )
          throw new Error('Incomplete enrichment storage')
        const rows = groups.flatMap((group) => group.rows)
        const input = { id, meta: job.meta, rows }
        if (
          rows.length !== completion.rowCount ||
          contributionHash(input, completion.service) !== completion.contentHash
        )
          throw new InvalidEnrichment()
        contributions.push({ service: completion.service, input })
      }
      return contributions
    },
    async claim(id, owner) {
      const job = await jobs.findOne({ _id: id })
      if (job?.status === 'published') return 'published'
      const claimed = await jobs.findOneAndUpdate(
        {
          _id: id,
          $or: [{ status: 'pending' }, { status: 'publishing', leaseUntil: { $lte: now() } }],
        },
        {
          $set: {
            status: 'publishing',
            leaseOwner: owner,
            leaseUntil: new Date(now().getTime() + leaseMs),
          },
        },
        { returnDocument: 'after' },
      )
      return claimed ? 'claimed' : 'busy'
    },
    async published(id, owner) {
      const result = await jobs.updateOne(
        { _id: id, status: 'publishing', leaseOwner: owner },
        { $set: { status: 'published' }, $unset: { leaseOwner: '', leaseUntil: '' } },
      )
      return result.matchedCount === 1
    },
    async release(id, owner) {
      await jobs.updateOne(
        { _id: id, status: 'publishing', leaseOwner: owner },
        {
          $set: { status: 'pending', lastError: { reason: 'ready-publication-failed', at: now() } },
          $unset: { leaseOwner: '', leaseUntil: '' },
        },
      )
    },
  }
}
