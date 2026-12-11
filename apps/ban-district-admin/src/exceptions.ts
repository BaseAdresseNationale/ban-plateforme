import type { Database } from './repository.js'

export const MAX_EXCEPTION_COGS = 1000

export class InvalidExceptionInput extends Error {}

export const parseExceptionCog = (value: unknown): string => {
  if (typeof value !== 'string' || !/^(?:[0-9]{5}|2[AB][0-9]{3})$/.test(value)) {
    throw new InvalidExceptionInput('Invalid commune code')
  }
  return value
}

export const parseExceptionCogs = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EXCEPTION_COGS) {
    throw new InvalidExceptionInput('Expected a bounded nonempty array of commune codes')
  }
  return value.map(parseExceptionCog)
}

export interface ExceptionReadRepository {
  list(): Promise<string[]>
  has(cog: string): Promise<boolean>
}

export const exceptionListQuery = 'SELECT cog FROM district_admin.authorized_cog ORDER BY cog'
export const exceptionHasQuery = 'SELECT cog FROM district_admin.authorized_cog WHERE cog = $1'

/** Ce registre autorise des exceptions de transfert ; il ne valide pas le COG officiel. */
export function createExceptionRepository(database: Database): ExceptionReadRepository {
  return {
    async list() {
      const { rows } = await database.query(exceptionListQuery)
      return rows.map((row) => parseExceptionCog(row.cog))
    },
    async has(cog) {
      // Une consultation inconnue reste false, comme la lecture historique du registre.
      if (!/^(?:[0-9]{5}|2[AB][0-9]{3})$/.test(cog)) return false
      const { rows } = await database.query(exceptionHasQuery, [cog])
      return rows.length !== 0
    },
  }
}
