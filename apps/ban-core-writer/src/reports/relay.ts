import type { Pool } from 'pg'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'
import { publishConfirmed } from '@ban/rabbitmq/pipeline'
import type { ReportImportCommand } from '@ban/shared-lib'

import { reportPublications } from './rabbitmq.js'

/** Durable outbox: publication failures leave the original database request pending. */
export const relayReportJobs = async (pool: Pool, broker: PublishBroker, limit = 10) => {
  let delivered = 0
  for (const kind of ['import', 'export'] as const) {
    for (let index = 0; index < limit; index++) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const { rows } = await client.query(`SELECT * FROM ban.report_${kind}
          WHERE dispatched_at IS NULL AND status='pending'
          ORDER BY ${kind === 'import' ? 'received_at' : 'created_at'},id
          LIMIT 1 FOR UPDATE SKIP LOCKED`)
        if (!rows.length) {
          await client.query('COMMIT')
          break
        }
        const job = rows[0]
        const command =
          kind === 'import'
            ? ({
                version: 1,
                importId: job.id,
                sourceId: job.source_id,
                format: job.format,
                payload: job.payload,
                receivedAt: new Date(job.received_at).toISOString(),
              } satisfies ReportImportCommand)
            : {
                id: job.id,
                sourceId: job.source_id,
                exportType: job.export_type,
                departments: job.departments,
              }
        await publishConfirmed(
          broker,
          kind === 'import' ? reportPublications.imports : reportPublications.exports,
          command,
        )
        await client.query(`UPDATE ban.report_${kind} SET dispatched_at=now() WHERE id=$1`, [
          job.id,
        ])
        await client.query('COMMIT')
        delivered++
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    }
  }
  return delivered
}
