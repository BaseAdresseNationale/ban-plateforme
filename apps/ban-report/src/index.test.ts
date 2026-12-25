import { EventEmitter } from 'node:events'
import { Server } from 'node:http'

import express from 'express'
import { expect, it, vi } from 'vitest'

import { startReportServer } from './index.js'

vi.mock('@ban/prisma-client', () => {
  throw new Error('Database must not load during import')
})
it('imports server factories without loading database or opening a listener', async () => {
  await expect(startReportServer({})).rejects.toThrow('configuration')
})

it('handles idle pool errors without exposing credentials and closes on startup failure', async () => {
  const pool = Object.assign(new EventEmitter(), { end: vi.fn() })
  vi.doMock('@ban/prisma-client', () => ({ pool }))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubEnv('PG_URL', 'postgresql://127.0.0.1:1/test')
  vi.stubEnv('BAN_REPORT_INTERNAL_TOKEN', 'fictional-internal-token-000000000000')
  try {
    const failure = Object.assign(new Error('occupied'), { code: 'EADDRINUSE' })
    vi.spyOn(express.application, 'listen').mockImplementation((...args: unknown[]) => {
      const server = new Server()
      const done = args.at(-1) as (error: Error) => void
      server.once('error', done)
      queueMicrotask(() => server.emit('error', failure))
      return server
    })
    await expect(startReportServer()).rejects.toBe(failure)

    expect(pool.end).toHaveBeenCalledOnce()
    expect(pool.emit('error', new Error('private-details'))).toBe(true)
    expect(log.mock.calls).toEqual([['ban-report: database connection lost']])
  } finally {
    vi.doUnmock('@ban/prisma-client')
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
})
