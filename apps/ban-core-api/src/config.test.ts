import { describe, expect, it } from 'vitest'

import { readCoreApiConfig } from './config.js'

const env = { MONGO_URI: 'mongodb://127.0.0.1:1', MONGO_DB: 'synthetic_lookup' }
describe('API startup configuration', () => {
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
