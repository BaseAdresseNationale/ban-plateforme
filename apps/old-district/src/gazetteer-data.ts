import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, lstat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'

export class GazetteerDataError extends Error {
  constructor(
    public readonly reason: 'missing' | 'invalid' | 'unreadable',
    message: string,
  ) {
    super(message)
  }
}

function readValue(raw: unknown): unknown {
  if (typeof raw !== 'string') throw new Error('Valeur Keyv absente.')
  let record: { value?: unknown; expires?: unknown } | null
  try {
    record = JSON.parse(raw)
  } catch {
    throw new Error('Valeur Keyv non JSON.')
  }
  if (!record || (record.expires !== null && record.expires !== undefined)) {
    throw new Error('Référentiel temporaire ou incompatible.')
  }
  return record.value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isPosition(value: unknown): boolean {
  return Array.isArray(value) && value.length >= 2 && value.every(Number.isFinite)
}

function isRing(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isPosition)) return false
  const first = value[0] as number[]
  const last = value[value.length - 1] as number[]
  return first[0] === last[0] && first[1] === last[1]
}

function isPolygon(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(isRing)
}

export async function validateGazetteer(dbPath: string, sha256?: string): Promise<void> {
  try {
    const info = await lstat(dbPath)
    if (!info.isFile() || info.size === 0) {
      throw new GazetteerDataError(
        'invalid',
        'Le chemin doit désigner un fichier SQLite régulier non vide.',
      )
    }
    await access(dbPath, constants.R_OK)
  } catch (error) {
    if (error instanceof GazetteerDataError) throw error
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    throw new GazetteerDataError(
      missing ? 'missing' : 'unreadable',
      missing
        ? 'Le fichier Gazetteer est absent.'
        : 'Le fichier Gazetteer est inaccessible ; vérifier les droits.',
    )
  }

  let db: DatabaseSync | undefined
  try {
    // Read-only: checking an absent or invalid database must never create or repair it.
    db = new DatabaseSync(dbPath, { readOnly: true })
    const check = db.prepare('PRAGMA quick_check(1)').get()
    if (check?.quick_check !== 'ok') throw new Error('Intégrité SQLite incorrecte.')
    const query = db.prepare('SELECT value FROM keyv WHERE key = ?')
    const items = readValue(query.get('keyv:items')?.value)
    if (!Array.isArray(items) || items.length === 0)
      throw new Error('Index Gazetteer absent ou vide.')
    const ids = new Set<string>()
    for (const item of items) {
      if (
        !isObject(item) ||
        typeof item.id !== 'string' ||
        ids.has(item.id) ||
        !Array.isArray(item.bbox) ||
        item.bbox.length !== 4 ||
        !item.bbox.every(Number.isFinite) ||
        item.bbox[0] > item.bbox[2] ||
        item.bbox[1] > item.bbox[3]
      ) {
        throw new Error('Index Gazetteer incompatible.')
      }
      ids.add(item.id)
      const feature = readValue(query.get(`keyv:${item.id}`)?.value)
      if (
        !isObject(feature) ||
        typeof feature.code !== 'string' ||
        !feature.code.trim() ||
        typeof feature.nom !== 'string' ||
        !feature.nom.trim() ||
        typeof feature.type !== 'string' ||
        !['commune', 'commune-ancienne', 'arrondissement-municipal'].includes(feature.type) ||
        !isObject(feature.contour)
      )
        throw new Error('Contour Gazetteer absent ou incompatible.')
      const { type, coordinates } = feature.contour
      if (
        !(type === 'Polygon' && isPolygon(coordinates)) &&
        !(
          type === 'MultiPolygon' &&
          Array.isArray(coordinates) &&
          coordinates.length > 0 &&
          coordinates.every(isPolygon)
        )
      ) {
        throw new Error('Géométrie Gazetteer incompatible.')
      }
    }
  } catch (error) {
    const detail =
      error instanceof Error && !('code' in error)
        ? error.message
        : 'Structure SQLite incompatible ou fichier illisible.'
    throw new GazetteerDataError('invalid', `Base Gazetteer invalide : ${detail}`)
  } finally {
    db?.close()
  }

  if (sha256) {
    try {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(dbPath)) hash.update(chunk)
      if (hash.digest('hex') !== sha256) {
        throw new GazetteerDataError(
          'invalid',
          'L’empreinte SHA-256 du Gazetteer ne correspond pas à GAZETTEER_SHA256.',
        )
      }
    } catch (error) {
      if (error instanceof GazetteerDataError) throw error
      throw new GazetteerDataError(
        'unreadable',
        'Impossible de lire le fichier pour vérifier son empreinte.',
      )
    }
  }
}

export function preparationError(dbPath: string, message: string): Error {
  return new Error(
    `${message}\nFichier attendu : ${dbPath}\n` +
      'Préparation : pnpm --filter @ban/old-district gazetteer:setup\n' +
      'Configurer GAZETTEER_DB_PATH ou autoriser GAZETTEER_DOWNLOAD_MODE=always pour un téléchargement sans interaction.\n' +
      'old-district reste indisponible : le merger attend sa contribution pour publier les BAL.',
  )
}
