import type { ExceptionEvent } from './exception-events.js'
import { parseExceptionEvent } from './exception-events.js'
import type { Database } from './repository.js'

export const pendingExceptionEventQuery = `
SELECT id, event FROM district_admin.exception_event_outbox
ORDER BY recorded_at, id FOR UPDATE SKIP LOCKED LIMIT 1`

export const createExceptionDelivery = (database: Database) => ({
  async deliverOne(publish: (event: ExceptionEvent) => Promise<void>) {
    const client = await database.connect()
    try {
      await client.query('BEGIN')
      await client.query("SET LOCAL statement_timeout = '10s'")
      const { rows } = await client.query(pendingExceptionEventQuery)
      if (!rows[0]) {
        await client.query('COMMIT')
        return false
      }
      const row = rows[0]
      const event = parseExceptionEvent(row.event)
      if (event.eventId !== row.id) throw new Error('Inconsistent exception notification')
      await publish(event)
      await client.query('DELETE FROM district_admin.exception_event_outbox WHERE id = $1::uuid', [
        row.id,
      ])
      await client.query('COMMIT')
      return true
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  },
})
