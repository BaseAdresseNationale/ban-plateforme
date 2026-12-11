import { randomUUID } from 'node:crypto'

import type { ExceptionEvent } from './exception-events.js'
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

export interface ExceptionAddResult {
  insertedCount: number
  alreadyExist: number
  duplicatesInRequest: number
}

export interface ExceptionRepository extends ExceptionReadRepository {
  add(cogs: unknown): Promise<ExceptionAddResult>
}

export const exceptionListQuery = 'SELECT cog FROM district_admin.authorized_cog ORDER BY cog'
export const exceptionHasQuery = 'SELECT cog FROM district_admin.authorized_cog WHERE cog = $1'
export const exceptionLockQuery = 'SELECT pg_advisory_xact_lock(196705041, 18)'
export const exceptionAddQuery = `
INSERT INTO district_admin.authorized_cog (cog)
SELECT cog FROM unnest($1::text[]) AS cog
ON CONFLICT (cog) DO NOTHING RETURNING cog`
export const insertExceptionEventQuery = `
INSERT INTO district_admin.exception_event_outbox (id, event) VALUES ($1::uuid, $2::jsonb)`

/** Ce registre autorise des exceptions de transfert ; il ne valide pas le COG officiel. */
export function createExceptionRepository(
  database: Database,
  now: () => Date = () => new Date(),
  eventId: () => string = randomUUID,
): ExceptionRepository {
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
    async add(input) {
      const cogs = parseExceptionCogs(input)
      const unique = [...new Set(cogs)]
      const client = await database.connect()
      try {
        await client.query('BEGIN')
        await client.query("SET LOCAL statement_timeout = '10s'")
        await client.query("SET LOCAL lock_timeout = '5s'")
        await client.query(exceptionLockQuery)
        const { rows } = await client.query(exceptionAddQuery, [unique])
        for (const row of rows) {
          const event: ExceptionEvent = {
            schemaVersion: 1,
            eventId: eventId(),
            producer: 'ban-district-admin',
            type: 'district.exception.added',
            occurredAt: now().toISOString(),
            severity: 'info',
            cog: parseExceptionCog(row.cog),
            message: 'Exception de transfert ajoutée',
          }
          await client.query(insertExceptionEventQuery, [event.eventId, JSON.stringify(event)])
        }
        await client.query('COMMIT')
        return {
          insertedCount: rows.length,
          alreadyExist: unique.length - rows.length,
          duplicatesInRequest: cogs.length - unique.length,
        }
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    },
  }
}
