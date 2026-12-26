import type { Db } from 'mongodb'

import { createLookupReader, lookupCollections } from '@ban/shared-lib'

export interface PublishedCommune {
  codeCommune: string
  nomCommune: string
  idRevision?: string | null
  dateRevision?: string | null
  nbVoies: number
  nbNumeros: number
  nbLieuxDits: number
  nbNumerosCertifies: number
}

export interface PublishedCommuneStore {
  aliases(cog: string, signal?: AbortSignal): Promise<Record<string, unknown>[]>
  manifests(ids: string[], signal?: AbortSignal): Promise<Record<string, unknown>[]>
  document(
    id: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null>
}

export class PublishedCommuneUnavailable extends Error {
  constructor() {
    super('Published commune snapshot unavailable')
  }
}

// Contrat de lecture publié : aucune collection de préparation, source BAL ou code du writer.
export function createPublishedCommuneStore(db: Db): PublishedCommuneStore {
  const options = { maxTimeMS: 2_000, timeoutMS: 2_500, readPreference: 'primary' as const }
  return {
    aliases: (cog, signal) =>
      db
        .collection(lookupCollections.aliases)
        .find(
          { alias: cog },
          {
            ...options,
            signal,
            projection: { _id: 1, alias: 1, districtId: 1, versionId: 1, documentId: 1, kind: 1 },
          },
        )
        .limit(1001)
        .toArray(),
    manifests: (ids, signal) =>
      db
        .collection<{ _id: string }>(lookupCollections.manifests)
        .find(
          { _id: { $in: ids } },
          {
            ...options,
            signal,
          },
        )
        .toArray(),
    document: (id, version, signal) =>
      db.collection<{ _id: string }>(lookupCollections.documents).findOne(
        { _id: id, versionId: version },
        {
          ...options,
          signal,
        },
      ),
  }
}

export function createPublishedCommuneReader(store: PublishedCommuneStore, timeoutMs = 12_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Invalid read deadline')
  const readOne = async (
    cog: string,
    signal?: AbortSignal,
  ): Promise<PublishedCommune | undefined> => {
    const lookup = createLookupReader({
      aliases: async (id) => {
        signal?.throwIfAborted()
        const aliases = await store.aliases(id, signal)
        if (aliases.some((alias) => alias.kind !== 'district'))
          throw new PublishedCommuneUnavailable()
        return aliases
      },
      manifests: async (ids) => {
        const manifests = await store.manifests(ids, signal)
        const expected = new Set(ids)
        const byDistrict = new Map<string, unknown>()
        for (const entry of manifests) {
          if (typeof entry._id !== 'string' || !expected.delete(entry._id))
            throw new PublishedCommuneUnavailable()
          byDistrict.set(entry._id, entry)
        }
        return byDistrict
      },
      document: (id, version) => store.document(id, version, signal),
    })
    // La réponse ne contient que les statistiques du document intégralement validé par Lookup.
    const payload = await lookup(cog)
    if (!payload) return undefined
    if (payload.type !== 'commune' || payload.codeCommune !== cog)
      throw new PublishedCommuneUnavailable()
    return {
      codeCommune: cog,
      nomCommune: String(payload.nomCommune),
      ...(payload.idRevision === undefined
        ? {}
        : { idRevision: payload.idRevision as string | null }),
      ...(payload.dateRevision === undefined
        ? {}
        : { dateRevision: payload.dateRevision as string | null }),
      nbVoies: Number(payload.nbVoies),
      nbNumeros: Number(payload.nbNumeros),
      nbLieuxDits: Number(payload.nbLieuxDits),
      nbNumerosCertifies: Number(payload.nbNumerosCertifies),
    }
  }
  return async (cogs: readonly string[], signal?: AbortSignal): Promise<PublishedCommune[]> => {
    if (cogs.length > 1000) throw new PublishedCommuneUnavailable()
    const pending = [...new Set(cogs)]
    const result: PublishedCommune[] = []
    let next = 0
    let failed = false
    const worker = async () => {
      while (!failed && !signal?.aborted && next < pending.length) {
        const cog = pending[next++]
        try {
          const commune = await readOne(cog, signal)
          if (commune) result.push(commune)
        } catch {
          failed = true
          throw new PublishedCommuneUnavailable()
        }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.all(Array.from({ length: Math.min(8, pending.length) }, worker)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            failed = true
            reject(new PublishedCommuneUnavailable())
          }, timeoutMs)
        }),
      ])
      signal?.throwIfAborted()
      return result
    } finally {
      clearTimeout(timer)
    }
  }
}
