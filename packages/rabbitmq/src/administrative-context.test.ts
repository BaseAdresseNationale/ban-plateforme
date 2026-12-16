import { describe, expect, it } from 'vitest'

import { parseAdministrativeContextUpdate } from './administrative-context.js'

const file = { url: 'https://example.invalid/synthetic.json', sha256: 'b'.repeat(64) }
const value = {
  districtId: '11111111-1111-4111-8111-111111111101',
  sourceCog: '96001',
  contentHash: 'a'.repeat(64),
  revision: 1,
  context: {
    code: '96001',
    name: 'COMMUNE FICTIVE',
    type: 'commune-actuelle',
    population: 0,
    postalCodes: [],
  },
  reference: {
    name: '@etalab/decoupage-administratif',
    version: '6.0.0',
    millesime: '2026',
    files: { communes: file, departements: file, regions: file },
  },
}

describe('administrative transport contract', () => {
  it('preserves zero, empty arrays and the full reference without loading any external data', () => {
    expect(parseAdministrativeContextUpdate(JSON.stringify(value))).toEqual(value)
  })
  it.each([
    null,
    {},
    { ...value, revision: 0 },
    { ...value, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...value, context: { ...value.context, code: '96002' } },
    { ...value, context: { ...value.context, population: -1 } },
    { ...value, reference: { ...value.reference, files: {} } },
  ])('rejects malformed transport %#', (input) => {
    expect(() => parseAdministrativeContextUpdate(input)).toThrow()
  })

  it.each([
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000001',
    'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
  ])('accepts district UUIDs already supported by the producer and PostgreSQL %#', (districtId) => {
    expect(parseAdministrativeContextUpdate({ ...value, districtId }).districtId).toBe(districtId)
  })

  it.each(['', 'abc', '00000000-0000-0000-0000-00000000000g', `${value.districtId}0`])(
    'rejects malformed district IDs %#',
    (districtId) => {
      expect(() => parseAdministrativeContextUpdate({ ...value, districtId })).toThrow()
    },
  )
})
