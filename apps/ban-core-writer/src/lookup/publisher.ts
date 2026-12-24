import { randomUUID } from 'node:crypto'

import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import type { LookupManifest } from '@ban/shared-lib'

import type { AdministrativeContext, ReadyBal } from './contracts.js'
import {
  InvalidLookupInput,
  PublicationBusy,
  hash,
  parseReadyBal,
  sourceHash,
} from './contracts.js'
import type { PreparedLookup } from './documents.js'
import { prepareLookupDocuments } from './documents.js'

export interface LookupRequest {
  _id: string
  districtId: string
  balId: string
  inputHash: string
  generation: number
  sourceId: string
}
export interface LookupVersion {
  _id: string
  districtId: string
  sourceId: string
  generation: number
  administrativeRevision: number
  administrativeHash: string
  context: AdministrativeContext
  createdAt: Date
  status: 'preparing' | 'prepared' | 'published' | 'superseded' | 'failed' | 'deleting' | 'deleted'
  documentCount?: number
}
export type PublishResult = 'published' | 'duplicate' | 'superseded' | 'changed'
export interface LookupStore {
  reserveMessage(
    id: string,
    inputHash: string,
    districtIds: string[],
    canonicalRank?: number,
  ): Promise<void>
  reserve(districtId: string, balId: string, inputHash: string): Promise<LookupRequest>
  manifest(districtId: string): Promise<LookupManifest | null>
  context(districtId: string): Promise<AdministrativeContext | null>
  saveSource(request: LookupRequest, bal: ReadyBal): Promise<void>
  loadSource(sourceId: string): Promise<ReadyBal>
  claim(version: LookupVersion, owner: string): Promise<LookupVersion>
  write(version: LookupVersion, documents: PreparedLookup[], owner: string): Promise<void>
  prepared(version: LookupVersion, owner: string, count: number): Promise<void>
  publish(version: LookupVersion, expectedVersion?: string): Promise<PublishResult>
  finish(version: Pick<LookupVersion, '_id'>, status: 'published' | 'superseded'): Promise<void>
  fail(version: LookupVersion, owner: string): Promise<void>
  cleanup(districtId: string): Promise<number>
}
export const compareRank = (
  a: Pick<LookupManifest, 'generation' | 'administrativeRevision'>,
  b: Pick<LookupManifest, 'generation' | 'administrativeRevision'>,
) => a.generation - b.generation || a.administrativeRevision - b.administrativeRevision
const administrativeContext = (bal: ReadyBal): AdministrativeContext => {
  try {
    const contexts = bal.rows.map((row) =>
      parseAdministrativeContextUpdate(row.ban_enrich_administrative_context),
    )
    const first = contexts[0]
    if (!first || contexts.some((context) => hash(context) !== hash(first)))
      throw new Error('inconsistent')
    return first
  } catch {
    throw new InvalidLookupInput('Missing or inconsistent administrative completion')
  }
}
const newestContext = (source: AdministrativeContext, cached: AdministrativeContext | null) => {
  if (!cached) return source
  if (
    cached.districtId !== source.districtId ||
    (cached.revision === source.revision && cached.contentHash !== source.contentHash)
  )
    throw new InvalidLookupInput('Conflicting administrative revision')
  return cached.revision > source.revision ? cached : source
}
export const inputHash = (bal: ReadyBal) => {
  const { orchestratedAt: _, ...meta } = bal.meta
  return hash({ id: bal.id, rows: bal.rows, meta, enrichment: bal.enrichment })
}

export const createLookupPublisher = (store: LookupStore, clock: () => Date = () => new Date()) => {
  const prepare = async (
    request: LookupRequest,
    bal: ReadyBal,
    admin: AdministrativeContext,
    expectedVersion?: string,
  ): Promise<PublishResult> => {
    const versionId = hash({
      sourceId: request.sourceId,
      generation: request.generation,
      revision: admin.revision,
      contextHash: admin.contentHash,
    })
    const desired: LookupVersion = {
      _id: versionId,
      districtId: request.districtId,
      sourceId: request.sourceId,
      generation: request.generation,
      administrativeRevision: admin.revision,
      administrativeHash: admin.contentHash,
      context: admin,
      createdAt: clock(),
      status: 'preparing',
    }
    const current = await store.manifest(request.districtId)
    if (current?.versionId === versionId) {
      await store.finish(desired, 'published')
      return 'duplicate'
    }
    if (current && compareRank(current, desired) >= 0) {
      await store.finish(desired, 'superseded')
      return 'superseded'
    }
    if (expectedVersion && current?.versionId !== expectedVersion) return 'changed'
    const owner = randomUUID()
    const version = await store.claim(desired, owner)
    if (['superseded', 'deleted', 'deleting'].includes(version.status)) return 'superseded'
    try {
      if (version.status !== 'prepared' && version.status !== 'published') {
        const documents = prepareLookupDocuments(bal, admin, version.createdAt)
        await store.write(version, documents, owner)
        await store.prepared(version, owner, documents.length)
        version.documentCount = documents.length
      }
      const result = await store.publish(version, expectedVersion)
      if (result !== 'changed')
        await store.finish(version, result === 'superseded' ? 'superseded' : 'published')
      return result
    } catch (error) {
      await store.fail(version, owner).catch(() => {})
      throw error
    }
  }
  return {
    async publishBal(input: unknown): Promise<PublishResult> {
      const bal = parseReadyBal(input)
      const partitions = new Map<string, ReadyBal['rows']>()
      for (const row of bal.rows) {
        if (typeof row.id_ban_commune !== 'string')
          throw new InvalidLookupInput('Missing BAL commune UUID')
        const rows = partitions.get(row.id_ban_commune) ?? []
        rows.push(row)
        partitions.set(row.id_ban_commune, rows)
      }
      await store.reserveMessage(
        bal.id,
        inputHash(bal),
        [...partitions.keys()].sort(),
        bal.canonicalRank,
      )
      const preparedParts = []
      for (const [districtId, rows] of partitions) {
        const part: ReadyBal = {
          ...bal,
          rows,
          enrichment: { ...bal.enrichment, sourceHash: sourceHash(bal.id, rows) },
        }
        const source = administrativeContext(part)
        if (source.districtId !== districtId)
          throw new InvalidLookupInput('Inconsistent BAL commune context')
        const request = await store.reserve(districtId, bal.id, inputHash(part))
        preparedParts.push({ districtId, part, source, request })
      }
      const results: PublishResult[] = []
      for (const { districtId, part, source, request } of preparedParts) {
        const current = await store.manifest(districtId)
        if (current && current.generation > request.generation) {
          results.push('superseded')
          continue
        }
        await store.saveSource(request, part)
        let result: PublishResult = 'changed'
        for (let attempt = 0; attempt < 5 && result === 'changed'; attempt++) {
          const admin = newestContext(source, await store.context(districtId))
          result = await prepare(request, part, admin)
          // A refresh may have completed before there was any manifest to update.
          if (result === 'published') {
            const latest = newestContext(admin, await store.context(districtId))
            if (latest.revision > admin.revision) result = 'changed'
          }
        }
        if (result === 'changed') throw new PublicationBusy()
        results.push(result)
      }
      return results.includes('published')
        ? 'published'
        : results.includes('duplicate')
          ? 'duplicate'
          : 'superseded'
    },
    async refreshContext(admin: AdministrativeContext): Promise<PublishResult> {
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await store.manifest(admin.districtId)
        if (!current) return 'duplicate'
        const bal = await store.loadSource(current.sourceId)
        const selected = newestContext(
          newestContext(administrativeContext(bal), parseAdministrativeContextUpdate(admin)),
          await store.context(admin.districtId),
        )
        if (selected.revision <= current.administrativeRevision) {
          await store.finish({ _id: current.versionId }, 'published')
          return 'duplicate'
        }
        const request = await store.reserve(admin.districtId, bal.id, inputHash(bal))
        if (request.generation !== current.generation)
          throw new InvalidLookupInput('Inconsistent active BAL source')
        const result = await prepare(request, bal, selected, current.versionId)
        if (result !== 'changed') return result
      }
      throw new PublicationBusy()
    },
    cleanup: (districtId: string) => store.cleanup(districtId),
  }
}
