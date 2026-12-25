import { describe, expect, it } from 'vitest'

import { readCoreApiConfig, readReportClientTokens, readReportUrl } from './config.js'

const env = { MONGO_URI: 'mongodb://127.0.0.1:1', MONGO_DB: 'synthetic_lookup' }
describe('API startup configuration', () => {
  it('ignores a stale report URL when disabled and rejects incomplete activation', () => {
    const url = { BAN_REPORT_URL: 'http://ban-report:3000' }
    expect(readReportUrl(url)).toBeUndefined()
    expect(readReportUrl({ ...url, BAN_REPORT_ENABLED: '0' })).toBeUndefined()
    expect(readReportUrl({ ...url, BAN_REPORT_ENABLED: '1' })).toBe(url.BAN_REPORT_URL)
    expect(() => readReportUrl({ BAN_REPORT_ENABLED: '1' })).toThrow('BAN_REPORT_URL')
    for (const value of ['', '01', 'true', '2']) {
      expect(() => readReportUrl({ ...url, BAN_REPORT_ENABLED: value })).toThrow(
        'BAN_REPORT_ENABLED',
      )
    }
  })

  it('keeps the existing default listener and supports explicit loopback/free port', () => {
    expect(readCoreApiConfig(env)).toEqual({
      port: 3000,
      host: '0.0.0.0',
      mongoUri: env.MONGO_URI,
      mongoDatabase: env.MONGO_DB,
    })
    expect(
      readCoreApiConfig({ ...env, BAN_CORE_API_PORT: '0', BAN_CORE_API_HOST: '127.0.0.1' }),
    ).toMatchObject({ port: 0, host: '127.0.0.1' })
  })
  it('builds a Mongo URI from existing variables without exposing credentials', () => {
    expect(
      readCoreApiConfig({
        MONGO_DB: 'synthetic',
        MONGO_HOST: '127.0.0.1',
        MONGO_PORT: '1',
        MONGO_USER: 'fictive user',
        MONGO_PASSWORD: 'fictive pass',
      }).mongoUri,
    ).toBe('mongodb://fictive%20user:fictive%20pass@127.0.0.1:1')
  })
  it.each(['::1', '[::1]'])('accepts a loopback IPv6 Mongo host %s', (host) => {
    expect(
      readCoreApiConfig({ MONGO_DB: 'synthetic', MONGO_HOST: host, MONGO_PORT: '1' }).mongoUri,
    ).toBe('mongodb://[::1]:1')
  })
  it.each([
    {},
    { ...env, MONGO_URI: 'https://example.invalid' },
    { ...env, MONGO_DB: 'bad/name' },
    { ...env, MONGO_DB: 'bad.name' },
    { ...env, PORT: '65536' },
    { ...env, PORT: 'NaN' },
    { ...env, PG_URL: 'postgresql://127.0.0.1' },
    { ...env, PG_URL: 'https://example.invalid' },
    { ...env, RABBITMQ_PORT: '65536' },
    { MONGO_DB: 'fictive', MONGO_HOST: '127.0.0.1', MONGO_PORT: '1', MONGO_USER: 'fictive' },
  ])('rejects invalid configuration %#', (input) => {
    expect(() => readCoreApiConfig(input)).toThrow()
  })
})

describe('report client credentials', () => {
  it.each([undefined, '', '  ', ' , , '])(
    'treats a blank list as no authorized clients',
    (value) => {
      expect(readReportClientTokens({ BAN_API_AUTHORIZED_TOKENS: value })).toEqual([])
    },
  )

  it('only removes empty entries and preserves non-empty values for validation', () => {
    const token = 'x'.repeat(36)
    expect(
      readReportClientTokens({ BAN_API_AUTHORIZED_TOKENS: ` , ${token} , , invalid, ` }),
    ).toEqual([token, 'invalid'])
  })
})
