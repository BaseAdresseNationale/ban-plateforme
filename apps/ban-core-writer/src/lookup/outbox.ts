import { setTimeout as pause } from 'node:timers/promises'

import type { Pool } from 'pg'

import { type PublishBroker, publishConfirmed } from '@ban/rabbitmq/pipeline'

import { parseWriterMessage } from '../deposit.js'
import { publications } from '../publications.js'
import { acceptedLookupMessage } from './accepted.js'
import type { ReadyBal } from './contracts.js'

type Register = (bal: ReadyBal) => Promise<void>

/** Une transaction par envoi. Un arrêt après confirmation peut redélivrer le même rang. */
export async function relayLookup(
  pool: Pool,
  broker: PublishBroker,
  report: (event: string) => void,
  register: Register,
) {
  const client = await pool.connect()
  let broken = false
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ rank: string; payload: string; attempts: number }>(
      `SELECT rank, payload, attempts FROM ban.writer_lookup_outbox
       WHERE attempts < 4 AND due_at <= now()
       ORDER BY due_at, rank LIMIT 1 FOR UPDATE SKIP LOCKED`,
    )
    const job = rows[0]
    if (job) {
      try {
        const ready = acceptedLookupMessage(parseWriterMessage(job.payload), job.rank)
        if (ready) {
          await register(ready)
          await publishConfirmed(broker, publications.lookupAccepted, ready)
        }
      } catch {
        await client.query(
          `UPDATE ban.writer_lookup_outbox SET attempts=attempts+1,
           due_at=clock_timestamp()+interval '30 seconds' WHERE rank=$1`,
          [job.rank],
        )
        await client.query('COMMIT')
        report(job.attempts === 3 ? 'lookup-relay-blocked' : 'lookup-relay-deferred')
        return true
      }
      await client.query('DELETE FROM ban.writer_lookup_outbox WHERE rank=$1', [job.rank])
    }
    await client.query('COMMIT')
    return Boolean(job)
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      broken = true
    })
    throw error
  } finally {
    client.release(broken)
  }
}

export function startLookupRelay(
  pool: Pool,
  broker: PublishBroker,
  report: (event: string) => void,
  register: Register,
) {
  const controller = new AbortController()
  const { signal } = controller
  const running = (async () => {
    while (!signal.aborted) {
      try {
        if (await relayLookup(pool, broker, report, register)) continue
      } catch {
        report('lookup-outbox-unavailable')
      }
      await pause(1000, undefined, { signal }).catch(() => {})
    }
  })()
  return () => {
    controller.abort()
    return running
  }
}
