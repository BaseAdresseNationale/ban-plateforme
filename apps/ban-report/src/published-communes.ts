import type { Db } from 'mongodb'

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

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const count = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const nullableText = (value: unknown) =>
  value === undefined || value === null || typeof value === 'string'

// Contrat de lecture publié : aucune collection de préparation, source BAL ou code du writer.
export function createPublishedCommuneStore(db: Db): PublishedCommuneStore {
  const options = { maxTimeMS: 2_000, timeoutMS: 2_500, readPreference: 'primary' as const }
  return {
    aliases: (cog, signal) =>
      db
        .collection('lookupAliases')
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
        .collection<{ _id: string }>('lookupManifests')
        .find(
          { _id: { $in: ids } },
          {
            ...options,
            signal,
            projection: { _id: 1, schemaVersion: 1, versionId: 1 },
          },
        )
        .toArray(),
    document: (id, version, signal) =>
      db.collection<{ _id: string }>('lookupDocuments').findOne(
        { _id: id, versionId: version },
        {
          ...options,
          signal,
          projection: {
            _id: 1,
            schemaVersion: 1,
            districtId: 1,
            versionId: 1,
            kind: 1,
            banId: 1,
            'payload.id': 1,
            'payload.type': 1,
            'payload.banId': 1,
            'payload.codeCommune': 1,
            'payload.nomCommune': 1,
            'payload.idRevision': 1,
            'payload.dateRevision': 1,
            'payload.nbVoies': 1,
            'payload.nbNumeros': 1,
            'payload.nbLieuxDits': 1,
            'payload.nbNumerosCertifies': 1,
          },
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
    let missingDocument = false
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted()
      const aliases = await store.aliases(cog, signal)
      if (aliases.length === 0) return undefined
      // Lire un élément supplémentaire détecte le dépassement : aucun résultat n’est tronqué.
      if (
        aliases.length > 1000 ||
        aliases.some(
          (alias) =>
            alias.alias !== cog ||
            alias.kind !== 'district' ||
            !['districtId', 'versionId', 'documentId'].every((key) => text(alias[key])),
        )
      )
        throw new PublishedCommuneUnavailable()
      const manifests = await store.manifests(
        [...new Set(aliases.map((alias) => String(alias.districtId)))],
        signal,
      )
      if (
        manifests.some(
          (manifest) =>
            !text(manifest._id) || manifest.schemaVersion !== 1 || !text(manifest.versionId),
        )
      ) {
        throw new PublishedCommuneUnavailable()
      }
      const current = new Map(manifests.map((manifest) => [manifest._id, manifest.versionId]))
      const active = new Map<string, Record<string, unknown>>()
      for (const alias of aliases) {
        if (current.get(alias.districtId) !== alias.versionId) continue
        active.set(JSON.stringify([alias.districtId, alias.versionId, alias.documentId]), alias)
      }
      if (active.size > 1) throw new PublishedCommuneUnavailable()
      if (active.size === 0) continue
      const alias = [...active.values()][0]
      const document = await store.document(
        String(alias.documentId),
        String(alias.versionId),
        signal,
      )
      if (document === null) {
        missingDocument = true
        continue
      }
      const payload = document.payload
      if (
        document._id !== alias.documentId ||
        document.schemaVersion !== 1 ||
        document.districtId !== alias.districtId ||
        document.versionId !== alias.versionId ||
        document.kind !== 'district' ||
        document.banId !== alias.districtId ||
        !record(payload) ||
        payload.type !== 'commune' ||
        payload.id !== cog ||
        payload.codeCommune !== cog ||
        payload.banId !== document.banId ||
        !text(payload.nomCommune) ||
        !nullableText(payload.idRevision) ||
        !nullableText(payload.dateRevision) ||
        !['nbVoies', 'nbNumeros', 'nbLieuxDits', 'nbNumerosCertifies'].every((key) =>
          count(payload[key]),
        )
      )
        throw new PublishedCommuneUnavailable()
      return {
        codeCommune: cog,
        nomCommune: payload.nomCommune,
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
    if (missingDocument) throw new PublishedCommuneUnavailable()
    return undefined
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
