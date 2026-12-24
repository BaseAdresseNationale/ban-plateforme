import type { Pool } from 'pg'
import { expect, it, vi } from 'vitest'

import { relayLookup, startLookupRelay } from './outbox.js'

const setup = () => {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.startsWith('SELECT') ? [{ rank: '1', payload: '{', attempts: 0 }] : [],
  }))
  const release = vi.fn()
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool
  const broker = { config: {}, publish: vi.fn() }
  const report = vi.fn()
  return { query, release, pool, broker, report }
}

it('defers a preparation error without disclosing the BAL or publishing it', async () => {
  const { pool, broker, report, release, query } = setup()
  await relayLookup(pool, broker, report, vi.fn())
  expect(query.mock.calls[2][0]).toContain('attempts=attempts+1')
  expect(report).toHaveBeenCalledExactlyOnceWith('lookup-relay-deferred')
  expect(broker.publish).not.toHaveBeenCalled()
  expect(release).toHaveBeenCalledExactlyOnceWith(false)
})

it('rolls back a storage failure, discards broken clients and stops without polling again', async () => {
  const { pool, broker, report, release, query } = setup()
  query.mockRejectedValue(new Error('synthetic storage outage'))
  const stop = startLookupRelay(pool, broker, report, vi.fn())
  await stop()
  expect(report).toHaveBeenCalledExactlyOnceWith('lookup-outbox-unavailable')
  expect(query.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'ROLLBACK'])
  expect(release).toHaveBeenCalledExactlyOnceWith(true)
})
