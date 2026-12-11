import { EventEmitter } from 'node:events'

import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'

import type { PublishBroker } from '@ban/rabbitmq/pipeline'

import { reportPublications } from './rabbitmq.js'
import { relayReportJobs } from './relay.js'

describe('durable report request delivery', () => {
  const setup = (confirmed: boolean) => {
    const actions: string[] = []
    const client = {
      async query(sql: string) {
        actions.push(sql)
        if (sql.startsWith('SELECT * FROM ban.report_import'))
          return {
            rows: [
              {
                id: 'import',
                source_id: 'source',
                format: 'json',
                payload: '{}',
                received_at: new Date('2026-12-01Z'),
              },
            ],
          }
        return { rows: [] }
      },
      release() {},
    }
    const pool = { connect: async () => client } as unknown as Pool
    const rabbit: PublishBroker = {
      config: {
        publications: {
          [reportPublications.imports]: {
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
        },
      },
      publish: async () => {
        const session = Object.assign(new EventEmitter(), { abort() {} })
        setImmediate(() => {
          actions.push(confirmed ? 'confirmed' : 'unroutable')
          session.emit(confirmed ? 'success' : 'return')
        })
        return session
      },
    }
    return { pool, rabbit, actions }
  }
  it('marks a request delivered only after a routed broker confirmation', async () => {
    const { pool, rabbit, actions } = setup(true)
    expect(await relayReportJobs(pool, rabbit, 1)).toBe(1)
    expect(
      actions.findIndex((value) => value.startsWith('UPDATE ban.report_import')),
    ).toBeGreaterThan(actions.indexOf('confirmed'))
  })
  it('rolls back without marking delivery when the broker returns the message', async () => {
    const { pool, rabbit, actions } = setup(false)
    await expect(relayReportJobs(pool, rabbit, 1)).rejects.toThrow()
    expect(actions).toContain('ROLLBACK')
    expect(actions.some((value) => value.startsWith('UPDATE ban.report_import'))).toBe(false)
  })
})
