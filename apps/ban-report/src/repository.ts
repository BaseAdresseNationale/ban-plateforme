import { randomUUID } from 'node:crypto'

import { enqueueDeliveries } from './deliveries.js'
import type { ReportEvent } from './event.js'
import { EventConflict, eventHash, parseEvent } from './event.js'

export interface QueryResult {
  rows: Record<string, unknown>[]
}
export interface DatabaseClient {
  query(sql: string, values?: unknown[]): Promise<QueryResult>
  release(destroy?: boolean): void
}
export interface Database {
  query(sql: string, values?: unknown[]): Promise<QueryResult>
  connect(): Promise<DatabaseClient>
}
export interface StoredEvent {
  id: string
  createdAt: string
  duplicate: boolean
}
export interface EventWriter {
  append(event: ReportEvent, options?: { generatedOccurredAt: true }): Promise<StoredEvent>
}

export function createEventRepository(
  database: Database,
  { enqueue = enqueueDeliveries }: { enqueue?: typeof enqueueDeliveries } = {},
): EventWriter {
  return {
    async append(input, options) {
      const event = parseEvent(input)
      const fingerprint = eventHash(event, options?.generatedOccurredAt)
      const connection = await database.connect()
      try {
        await connection.query('BEGIN')
        const inserted = await connection.query(
          `
          INSERT INTO ban_report.event (producer, event_id, id, fingerprint, payload, collector_version)
          VALUES ($1, $2, $3::uuid, $4, $5::jsonb, 2)
          ON CONFLICT (producer, event_id) DO NOTHING RETURNING id, created_at`,
          [event.producer, event.eventId, randomUUID(), fingerprint, JSON.stringify(event)],
        )
        let row = inserted.rows[0]
        const duplicate = row === undefined
        if (!row) {
          const current = await connection.query(
            `
            SELECT id, fingerprint, created_at FROM ban_report.event
            WHERE producer=$1 AND event_id=$2`,
            [event.producer, event.eventId],
          )
          row = current.rows[0]
          if (!row || row.fingerprint !== fingerprint)
            throw new EventConflict('Event content differs')
        }
        if (!duplicate && event.revisionId !== undefined && event.revisionId !== null) {
          await connection.query(
            `
            INSERT INTO ban.revisions
              (id, "revisionId", cog, "districtId", "districtName", status, message, "createdAt")
            VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6::ban.enum_revisions_status, $7, $8)`,
            [
              row.id,
              event.revisionId,
              event.cog,
              event.districtId ?? null,
              event.districtName ?? null,
              event.severity,
              event.message ?? null,
              row.created_at,
            ],
          )
        }
        if (!duplicate) await enqueue(connection, event, String(row.id))
        await connection.query('COMMIT')
        return {
          id: String(row.id),
          createdAt: (row.created_at instanceof Date
            ? row.created_at
            : new Date(String(row.created_at))
          ).toISOString(),
          duplicate,
        }
      } catch (error) {
        await connection.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        connection.release()
      }
    },
  }
}
