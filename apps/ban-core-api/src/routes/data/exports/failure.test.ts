import { expect, it, vi } from 'vitest'

import { logger } from '@ban/tools'

import { BrokerUnavailable } from '../../../rabbitmq.broker.js'
import { exportFailure } from './failure.js'

vi.mock('@ban/tools', () => ({ logger: { error: vi.fn() } }))

it('returns a tracking token only after registration and logs only safe diagnostics', () => {
  const json = vi.fn()
  const status = vi.fn(() => ({ json }))
  const error = Object.assign(new BrokerUnavailable(), { exportToken: 'test-token' })
  exportFailure({ status }, error, 'diff')
  expect(status).toHaveBeenCalledWith(503)
  expect(json).toHaveBeenCalledWith(expect.objectContaining({ response: { token: 'test-token' } }))
  expect(logger.error).toHaveBeenLastCalledWith('[ban-core-api] Export diff failed (rabbitmq)')
  for (const [code, reason] of [
    ['42601', '42601'],
    ['ECONNRESET', 'ECONNRESET'],
    ['private data', 'internal'],
  ]) {
    exportFailure({ status }, Object.assign(new Error('private data'), { code }), 'full')
    expect(logger.error).toHaveBeenLastCalledWith(`[ban-core-api] Export full failed (${reason})`)
  }
})

it.each([
  [new BrokerUnavailable(), 503],
  [Object.assign(new Error('private'), { code: 'ECONNREFUSED' }), 503],
  [Object.assign(new Error('private'), { code: '57P01' }), 503],
  [new Error('Connection terminated unexpectedly'), 503],
  [new Error('Query read timeout'), 503],
  [Object.assign(new Error('private'), { code: '42601' }), 500],
  [new Error('private'), 500],
] as const)(
  'reports unavailable dependencies separately from internal errors %#',
  (error, code) => {
    const json = vi.fn()
    const status = vi.fn(() => ({ json }))
    exportFailure({ status }, error)
    expect(status).toHaveBeenCalledExactlyOnceWith(code)
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'error',
        message: code === 503 ? 'Export service unavailable' : 'Internal server error',
        response: {},
      }),
    )
  },
)
