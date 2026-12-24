import { describe, expect, it } from 'vitest'

import { catchupOptions } from './catchup.js'
import { fixtureIds } from './test-support/fixture.js'

const args = ['--database', 'lookup_test', '--district', fixtureIds[0]]
const env = { MONGO_DB: 'lookup_test', MONGO_HOST: '127.0.0.1', MONGO_PORT: '1' }

describe('administrative catch-up controls', () => {
  it('defaults to read only and uses the same explicit URI precedence as the writer', () => {
    expect(catchupOptions(args, env)).toEqual({
      db: 'lookup_test',
      districtId: fixtureIds[0],
      apply: false,
      url: 'mongodb://127.0.0.1:1',
    })
    const uri = 'mongodb://127.0.0.1:2'
    expect(() => catchupOptions(args, { ...env, MONGO_URI: uri })).toThrow('configuration')
    expect(
      catchupOptions([...args, '--apply'], { MONGO_DB: env.MONGO_DB, MONGO_URI: uri }),
    ).toMatchObject({
      apply: true,
      url: uri,
    })
  })
  it('uses the canonical district UUID in both modes', () => {
    const district = 'ABCDEF00-0000-4000-8000-000000000001'
    for (const flags of [[], ['--apply']]) {
      const options = catchupOptions([...args.slice(0, 3), district, ...flags], env)
      expect(options.districtId).toBe(district.toLowerCase())
    }
  })
  it('fails closed on a different database, an invalid district or an ambiguous action', () => {
    for (const invalid of [
      [],
      [...args.slice(0, 3), 'all', '--apply'],
      [...args, '--force'],
      [...args, '--apply', '--apply'],
    ])
      expect(() => catchupOptions(invalid, env)).toThrow()
    expect(() => catchupOptions(args, { ...env, MONGO_DB: 'other' })).toThrow()
  })
})
