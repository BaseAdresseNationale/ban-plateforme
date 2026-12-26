import { randomUUID } from 'node:crypto'

import type { ReportEvent } from './event.js'
import { parseEvent } from './event.js'
import type { Database, DatabaseClient } from './repository.js'

export async function enqueueDeliveries(
  connection: DatabaseClient,
  event: ReportEvent,
  storedId: string,
) {
  // Verrou partagé jusqu’au commit du journal pour sérialiser l’envoi et la désactivation.
  await connection.query(
    `INSERT INTO ban_report.delivery (id,event_id,subscription_id)
    SELECT gen_random_uuid(),$1::uuid,id FROM ban.subscribers
    WHERE "isActive" AND $2::varchar=ANY("statusesToFollow")
      AND (cardinality("districtsToFollow")=0 OR $3::varchar=ANY("districtsToFollow"))
    ORDER BY id FOR SHARE
    ON CONFLICT (event_id,subscription_id) DO NOTHING`,
    [storedId, event.severity, event.cog ?? null],
  )
}
export interface Delivery {
  id: string
  claimToken: string
  attempts: number
  webhookUrl: string
  event: ReportEvent
}
export type DeliveryOutcome =
  | { ok: true; status: number }
  | {
      ok: false
      reason: 'destination_refused' | 'http_failure' | 'transport_failure'
      status?: number
    }
export interface DeliveryStore {
  claim(): Promise<Delivery | undefined>
  finish(delivery: Delivery, outcome: DeliveryOutcome): Promise<void>
}
export function createDeliveryStore(database: Pick<Database, 'query'>): DeliveryStore {
  return {
    async claim() {
      await database.query(`UPDATE ban_report.delivery SET state='failed',last_reason='lease_expired',finished_at=clock_timestamp()
        WHERE state='inflight' AND lease_until<clock_timestamp() AND attempts>=5`)
      await database.query(`UPDATE ban_report.delivery d SET state='cancelled',last_reason='subscription_disabled',finished_at=clock_timestamp()
        FROM ban.subscribers s WHERE s.id=d.subscription_id AND NOT s."isActive"
          AND (d.state='pending' OR (d.state='inflight' AND d.lease_until<clock_timestamp()))`)
      const token = randomUUID()
      const result = await database.query(
        `WITH candidate AS (
        SELECT d.id FROM ban_report.delivery d JOIN ban.subscribers s ON s.id=d.subscription_id
        WHERE s."isActive" AND d.attempts<5 AND
          ((d.state='pending' AND d.available_at<=clock_timestamp()) OR (d.state='inflight' AND d.lease_until<clock_timestamp()))
        ORDER BY d.available_at,d.created_at FOR UPDATE OF d SKIP LOCKED LIMIT 1
      ), claimed AS (
        UPDATE ban_report.delivery d SET state='inflight',attempts=attempts+1,
          lease_until=clock_timestamp()+interval '60 seconds',claim_token=$1::uuid
        FROM candidate c WHERE d.id=c.id RETURNING d.*
      ) SELECT c.id,c.claim_token,c.attempts,s."webhookUrl",e.payload
        FROM claimed c JOIN ban.subscribers s ON s.id=c.subscription_id JOIN ban_report.event e ON e.id=c.event_id`,
        [token],
      )
      const row = result.rows[0]
      if (!row) return undefined
      return {
        id: String(row.id),
        claimToken: String(row.claim_token),
        attempts: Number(row.attempts),
        webhookUrl: String(row.webhookUrl),
        event: parseEvent(row.payload),
      }
    },
    async finish(delivery, outcome) {
      const terminal = outcome.ok || delivery.attempts >= 5
      await database.query(
        `UPDATE ban_report.delivery SET state=$3,last_reason=$4,http_status=$5,
        available_at=clock_timestamp()+make_interval(secs=>$6),lease_until=NULL,claim_token=NULL,
        finished_at=CASE WHEN $7 THEN clock_timestamp() ELSE NULL END
        WHERE id=$1::uuid AND claim_token=$2::uuid
          AND (state='inflight' OR (state='cancelled' AND $3='delivered'))`,
        [
          delivery.id,
          delivery.claimToken,
          outcome.ok ? 'delivered' : terminal ? 'failed' : 'pending',
          outcome.ok ? null : outcome.reason,
          outcome.status ?? null,
          Math.min(3600, 30 * 2 ** (delivery.attempts - 1)),
          terminal,
        ],
      )
    },
  }
}
export async function runDeliveryBatch(
  store: DeliveryStore,
  send: (delivery: Delivery) => Promise<DeliveryOutcome>,
  maximum = 20,
  signal?: AbortSignal,
) {
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 100)
    throw new Error('Invalid delivery batch size')
  let count = 0
  while (count < maximum && !signal?.aborted) {
    const delivery = await store.claim()
    if (!delivery) break
    let outcome: DeliveryOutcome
    try {
      outcome = await send(delivery)
    } catch {
      outcome = { ok: false, reason: 'transport_failure' }
    }
    await store.finish(delivery, outcome)
    count++
  }
  return count
}
