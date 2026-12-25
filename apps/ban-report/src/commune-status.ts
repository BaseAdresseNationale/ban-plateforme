import { type CurrentRevision, CurrentRevisionsUnavailable } from './current-revisions.js'
import type { PublishedCommune } from './published-communes.js'
import type { ReportReader } from './reads.js'
import { legacyCog } from './reads.js'
import type { Database } from './repository.js'

export class InvalidStatusRequest extends Error {}

export function requestedCogs(query: unknown, body?: unknown): string[] {
  let cogs: string[]
  if (body === undefined) {
    if (typeof query !== 'string' || !query.trim()) {
      throw new InvalidStatusRequest('Paramètre "cogs" requis (ex. cogs=75056,13001)')
    }
    cogs = query
      .split(',')
      .map((value) => value.trim())
      .filter(legacyCog)
    if (cogs.length === 0)
      throw new InvalidStatusRequest('Aucun code commune valide (5 chiffres) dans "cogs"')
  } else {
    const value = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    cogs = Array.isArray(value.cogs)
      ? value.cogs
          .filter((item) => typeof item === 'string' || typeof item === 'number')
          .map(String)
          .filter(legacyCog)
      : Array.isArray(value.communes)
        ? value.communes.flatMap((commune) =>
            commune &&
            typeof commune === 'object' &&
            typeof commune.cog === 'string' &&
            legacyCog(commune.cog)
              ? [commune.cog]
              : [],
          )
        : []
    if (cogs.length === 0) {
      throw new InvalidStatusRequest(
        'Body invalide : fournir "cogs" (tableau) ou "communes" (tableau d’objets avec "cog")',
      )
    }
  }
  if (cogs.length > 1000) throw new InvalidStatusRequest('Maximum 1000 communes par requête')
  return cogs
}

export interface CommuneStatus {
  cog: string
  status: 'success' | 'warning' | 'error'
  label: string
  nomCommune?: string | null
  dateRevision?: string | null
  idRevision?: string | null
  nbVoies?: number
  nbNumeros?: number
  nbLieuxDits?: number
  nbNumerosCertifies?: number
  tauxCertifies?: number | null
}
export type CommuneStatusService = (cogs: readonly string[]) => Promise<CommuneStatus[]>

export function computeCommuneStatus(
  published: string | null,
  current: CurrentRevision | undefined,
  alert: string | undefined,
  now: number,
): Pick<CommuneStatus, 'status' | 'label'> {
  if (current && !current.id?.trim()) throw new CurrentRevisionsUnavailable()
  if (!current) return { status: 'warning', label: 'Aucune révision' }
  if (current.id !== published) {
    if (current.publishedAt && (now - Date.parse(current.publishedAt)) / 3_600_000 < 1) {
      return { status: 'warning', label: 'En cours' }
    }
    return { status: 'error', label: 'Erreur' }
  }
  if (alert === 'error') return { status: 'error', label: 'Erreur' }
  if (alert === 'warning') return { status: 'warning', label: 'Avertissement' }
  return { status: 'success', label: 'Valide' }
}

export function createRevisionStatusReader(database: Pick<Database, 'query'>) {
  return async (
    pairs: { cog: string; revisionId: string }[],
  ): Promise<ReadonlyMap<string, string>> => {
    if (pairs.length === 0) return new Map()
    const { rows } = await database.query(
      `
      SELECT DISTINCT ON (cog, "revisionId") cog, "revisionId", status
      FROM ban.revisions
      WHERE cog=ANY($1::varchar[]) AND "revisionId"=ANY($2::varchar[])
      ORDER BY cog,"revisionId","createdAt" DESC,id DESC`,
      [
        [...new Set(pairs.map((pair) => pair.cog))],
        [...new Set(pairs.map((pair) => pair.revisionId))],
      ],
    )
    return new Map(rows.map((row) => [`${row.cog}:${row.revisionId}`, String(row.status)]))
  }
}

export function createCommuneStatusService(options: {
  history: Pick<ReportReader, 'errors' | 'warnings'>
  published(cogs: readonly string[]): Promise<PublishedCommune[]>
  current(): Promise<ReadonlyMap<string, CurrentRevision>>
  revisionStatuses(
    pairs: { cog: string; revisionId: string }[],
  ): Promise<ReadonlyMap<string, string>>
  now?: () => number
}): CommuneStatusService {
  return async (cogs) => {
    const [errors, warnings, published] = await Promise.all([
      options.history.errors(500),
      options.history.warnings(1000),
      options.published(cogs),
    ])
    const errorCogs = new Set(errors.map((row) => row.cog))
    const warningCogs = new Set(warnings.map((row) => row.cog))
    const byCog = new Map(published.map((row) => [row.codeCommune, row]))
    const remaining = cogs.filter((cog) => !errorCogs.has(cog) && !warningCogs.has(cog))
    const current = remaining.length ? await options.current() : new Map<string, CurrentRevision>()
    const matches = remaining.flatMap((cog) => {
      const revisionId = byCog.get(cog)?.idRevision
      return typeof revisionId === 'string' && revisionId === current.get(cog)?.id
        ? [{ cog, revisionId }]
        : []
    })
    const statuses = await options.revisionStatuses(matches)
    return cogs.map((cog) => {
      const commune = byCog.get(cog)
      const infos = commune
        ? {
            nomCommune: commune.nomCommune ?? null,
            dateRevision: commune.dateRevision ?? null,
            idRevision: commune.idRevision ?? null,
            nbVoies: commune.nbVoies,
            nbNumeros: commune.nbNumeros,
            nbLieuxDits: commune.nbLieuxDits,
            nbNumerosCertifies: commune.nbNumerosCertifies,
            tauxCertifies:
              commune.nbNumeros > 0
                ? Math.round((commune.nbNumerosCertifies / commune.nbNumeros) * 100)
                : null,
          }
        : {}
      const state = errorCogs.has(cog)
        ? { status: 'error' as const, label: 'Erreur' }
        : warningCogs.has(cog)
          ? { status: 'warning' as const, label: 'Avertissement' }
          : computeCommuneStatus(
              commune?.idRevision ?? null,
              current.get(cog),
              statuses.get(`${cog}:${commune?.idRevision}`),
              (options.now ?? Date.now)(),
            )
      return { cog, ...infos, ...state }
    })
  }
}
