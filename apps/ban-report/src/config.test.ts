import { expect, it } from 'vitest'

import { reportConfiguration } from './config.js'

const environment = {
  PG_URL: 'postgresql://test@127.0.0.1:1/ban_report_test',
  BAN_REPORT_INTERNAL_TOKEN: 'fictional-internal-token-000000000000',
}
it('requires explicit destinations and secret and defaults to loopback ephemeral port', () => {
  expect(reportConfiguration(environment)).toMatchObject({ host: '127.0.0.1', port: 0 })
  for (const patch of [
    { PG_URL: undefined },
    { PG_URL: 'https://invalid.example' },
    { BAN_REPORT_INTERNAL_TOKEN: 'short' },
    { BAN_REPORT_PORT: '-1' },
  ])
    expect(() => reportConfiguration({ ...environment, ...patch })).toThrow()
})

it('does not expose malformed connection inputs in configuration errors', () => {
  expect.assertions(2)
  try {
    reportConfiguration({ ...environment, PG_URL: 'invalid://[fictional-credential' })
  } catch (error) {
    expect(JSON.stringify(error)).not.toContain('fictional-credential')
    expect(String(error)).toBe('Error: Invalid report database configuration')
  }
})
