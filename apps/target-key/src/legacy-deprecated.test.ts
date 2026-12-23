import { describe, expect, it, vi } from 'vitest'

import { InvalidTargetKeyInput } from './errors.js'
import { enrichMessage, prepareMessage } from './keys.js'
import { assignLegacyDeprecatedIds } from './legacy-deprecated.js'

const ids = [1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const row = (extra = {}) => ({
  __balRowIndex: 0,
  id_ban_commune: ids[0],
  id_ban_toponyme: ids[1],
  id_ban_adresse: ids[2],
  commune_insee: '96001',
  voie_nom: 'Voie fictive',
  numero: 12,
  cle_interop: '96001_a001_00012',
  ban_enrich_retained_cle_interop: '96001_a001_00012',
  ...extra,
})

describe('BAL-local deprecated legacy lookup identifiers', () => {
  it('keeps an available interop key, the UUIDs and the target keys unchanged', () => {
    const input = prepareMessage({ id: 'legacy-fixture', rows: [row()] })
    const result = enrichMessage(input, {}).rows[0]
    expect(result).toMatchObject({
      cle_interop: '96001_a001_00012',
      ban_enrich_retained_cle_interop: '96001_a001_00012',
      id_ban_adresse: ids[2],
      ban_enrich_legacy_deprecated_id_district: '96001',
      ban_enrich_legacy_deprecated_id_toponym: '96001_a001',
      ban_enrich_legacy_deprecated_id_address: '96001_a001_00012',
      ban_enrich_ban_target_keys_address: ['96001~VOIE-FICTIVE~12'],
    })
    expect(result).not.toHaveProperty('ban_enrich_deprecated_cle_interop')
  })
  it('shares one ID for positions of the same object and differentiates distinct UUIDs', () => {
    const source = [
      row(),
      row({ __balRowIndex: 1, position: 'bâtiment', long: 0.1 }),
      row({ __balRowIndex: 2, id_ban_adresse: ids[3] }),
      row({ __balRowIndex: 3, id_ban_adresse: ids[4] }),
    ]
    const result = assignLegacyDeprecatedIds(source)
    expect(result[0].ban_enrich_legacy_deprecated_id_address).toBe(
      result[1].ban_enrich_legacy_deprecated_id_address,
    )
    expect(new Set(result.map((r) => r.ban_enrich_legacy_deprecated_id_address)).size).toBe(3)
    for (const [index, item] of result.entries()) {
      expect(item.cle_interop).toBe(source[index].cle_interop)
      expect(item.ban_enrich_retained_cle_interop).toBe(
        source[index].ban_enrich_retained_cle_interop,
      )
      expect(item.ban_enrich_legacy_deprecated_id_address).toMatch(/^96001_[a-z0-9]{4,6}_00012$/)
    }
    expect(assignLegacyDeprecatedIds(source)).toEqual(result)
    expect(assignLegacyDeprecatedIds(result)).toEqual(result)
  })
  it('keeps multiple addresses of one toponym together while allowing different interop codes', () => {
    const result = assignLegacyDeprecatedIds([
      row(),
      row({
        __balRowIndex: 1,
        id_ban_adresse: ids[3],
        numero: 13,
        cle_interop: '96001_b002_00013',
        ban_enrich_retained_cle_interop: '96001_b002_00013',
      }),
    ])
    expect(result.map((r) => r.ban_enrich_legacy_deprecated_id_toponym)).toEqual([
      '96001_a001',
      '96001_a001',
    ])
    expect(result[1].ban_enrich_legacy_deprecated_id_address).toBe('96001_b002_00013')
  })
  it('changes only the road part, preserves suffixes, and handles successive collisions', () => {
    const generate = vi
      .fn()
      .mockReturnValueOnce('abc123')
      .mockReturnValueOnce('abc123')
      .mockReturnValueOnce('def456')
    const source = [
      row({ ban_enrich_retained_cle_interop: '96001_a001_00012_bis_a' }),
      row({ id_ban_adresse: ids[3], ban_enrich_retained_cle_interop: '96001_a001_00012_bis_a' }),
      row({ id_ban_adresse: ids[4], ban_enrich_retained_cle_interop: '96001_a001_00012_bis_a' }),
    ]
    expect(
      assignLegacyDeprecatedIds(source, generate).map(
        (r) => r.ban_enrich_legacy_deprecated_id_address,
      ),
    ).toEqual(['96001_a001_00012_bis_a', '96001_abc123_00012_bis_a', '96001_def456_00012_bis_a'])
    expect(generate).toHaveBeenCalledTimes(3)
  })
  it('differentiates separate toponyms, shares their repeated lines, and ignores 99999 addresses', () => {
    const result = assignLegacyDeprecatedIds([
      row({
        numero: 99999,
        id_ban_adresse: undefined,
        ban_enrich_retained_cle_interop: '96001_a001_99999',
      }),
      row({
        numero: 99999,
        id_ban_adresse: undefined,
        id_ban_toponyme: ids[3],
        ban_enrich_retained_cle_interop: '96001_a001_99999',
      }),
      row({
        numero: 99999,
        id_ban_adresse: undefined,
        id_ban_toponyme: ids[3],
        ban_enrich_retained_cle_interop: '96001_a001_99999',
      }),
    ])
    expect(result[0].ban_enrich_legacy_deprecated_id_toponym).not.toBe(
      result[1].ban_enrich_legacy_deprecated_id_toponym,
    )
    expect(result[1].ban_enrich_legacy_deprecated_id_toponym).toBe(
      result[2].ban_enrich_legacy_deprecated_id_toponym,
    )
    for (const item of result)
      expect(item).not.toHaveProperty('ban_enrich_legacy_deprecated_id_address')
  })
  it('uses the existing writer fallback without treating positions or interop keys as identities', () => {
    const source = row({
      id_ban_commune: undefined,
      id_ban_toponyme: undefined,
      id_ban_adresse: undefined,
    })
    const result = assignLegacyDeprecatedIds([source, { ...source, long: 1 }])
    expect(result[0].ban_enrich_legacy_deprecated_id_address).toBe('96001_a001_00012')
    expect(result[1].ban_enrich_legacy_deprecated_id_address).toBe(
      result[0].ban_enrich_legacy_deprecated_id_address,
    )
  })
  it.each(['2A', '2B'])('groups mixed-case %s codes without changing source fields', (prefix) => {
    const cog = `${prefix}001`
    const district = cog.toLowerCase()
    const rows = [cog, district].map((commune_insee, __balRowIndex) => ({
      __balRowIndex,
      commune_insee,
      voie_nom: 'Voie fictive',
      numero: 12,
      cle_interop: `${district}_a001_00012`,
    }))
    const message = prepareMessage({ id: 'legacy-cog', rows })
    const result = enrichMessage(message, {}).rows
    expect(result.map((r) => r.commune_insee)).toEqual([cog, district])
    for (const item of result) {
      expect(item).toMatchObject({
        ban_enrich_legacy_deprecated_id_district: district,
        ban_enrich_legacy_deprecated_id_toponym: `${district}_a001`,
        ban_enrich_legacy_deprecated_id_address: `${district}_a001_00012`,
      })
    }
    expect(enrichMessage(message, {}).rows).toEqual(result)
  })
  it('shares the toponym alias with unkeyed rows in either order without inventing addresses', () => {
    const empty = { numero: '', cle_interop: '', id_ban_adresse: '' }
    const rows = [
      row(empty),
      row({ __balRowIndex: 1 }),
      row({ __balRowIndex: 2, numero: 99999, cle_interop: '96001_b002_99999' }),
      row({ ...empty, __balRowIndex: 3, id_ban_toponyme: ids[3] }),
    ]
    const result = enrichMessage(prepareMessage({ id: 'legacy-toponym', rows }), {}).rows
    for (const item of result.slice(0, 3)) {
      expect(item.ban_enrich_legacy_deprecated_id_toponym).toBe('96001_a001')
    }
    expect(result[3]).not.toHaveProperty('ban_enrich_legacy_deprecated_id_toponym')
    for (const index of [0, 2, 3]) {
      expect(result[index]).not.toHaveProperty('ban_enrich_legacy_deprecated_id_address')
      expect(result[index]).not.toHaveProperty('ban_enrich_retained_cle_interop')
    }
  })
  it('resolves a standalone 99999 through the registry without creating address keys', () => {
    const isolated = row({ numero: '99999', cle_interop: '96001_x001_99999' })
    const input = prepareMessage({ id: 'legacy-isolated', rows: [isolated] })
    expect(input.roads).toHaveLength(1)
    expect(input.roads[0]).toMatchObject({ cog: '96001', toponymID: ids[1] })
    expect(() => enrichMessage(input, {})).toThrow(InvalidTargetKeyInput)
    const [result] = enrichMessage(input, { [input.rowKeys[0]]: 'abc123' }).rows
    expect(result).toMatchObject({
      cle_interop: '96001_x001_99999',
      ban_enrich_legacy_deprecated_id_toponym: '96001_abc123',
    })
    expect(result).not.toHaveProperty('ban_enrich_legacy_deprecated_id_address')
    expect(result).not.toHaveProperty('ban_enrich_retained_cle_interop')
    expect(result).not.toHaveProperty('ban_enrich_deprecated_cle_interop')
    expect(result).not.toHaveProperty('ban_enrich_ban_target_keys_address')
  })
  it('uses a permanent toponym prefix before allocating and prioritizes a shared address', () => {
    const missing = row({ numero: 99999, cle_interop: '', id_ban_adresse: '' })
    const permanent = row({ __balRowIndex: 1, numero: 99999, cle_interop: '96001_b002_99999' })
    const rows = [missing, permanent]
    const isolated = prepareMessage({ id: 'legacy-supplied', rows })
    expect(isolated.roads).toEqual([])
    for (const item of enrichMessage(isolated, {}).rows) {
      expect(item.ban_enrich_legacy_deprecated_id_toponym).toBe('96001_b002')
    }
    const shared = prepareMessage({
      id: 'legacy-shared',
      rows: [...rows, row({ __balRowIndex: 2 })],
    })
    expect(shared.roads).toEqual([])
    for (const item of enrichMessage(shared, {}).rows) {
      expect(item.ban_enrich_legacy_deprecated_id_toponym).toBe('96001_a001')
    }
  })
  it('does not allocate from a 99999 line in a file with incomplete BAN identifiers', () => {
    const rows = [
      row({ numero: 99999, cle_interop: '96001_x001_99999' }),
      row({ __balRowIndex: 1, voie_nom: 'Autre voie', id_ban_adresse: '' }),
    ]
    const input = prepareMessage({ id: 'legacy-fallback', rows })
    expect(input.roads).toEqual([])
    expect(enrichMessage(input, {}).rows[0]).not.toHaveProperty(
      'ban_enrich_legacy_deprecated_id_toponym',
    )
  })
  it('rejects a collision that would exceed the 512-character persistence limit', () => {
    const prepare = (length: number) => {
      const cle_interop = '96001_a001_00012_'.padEnd(length, 'a')
      const rows = [
        row({ cle_interop }),
        row({ cle_interop, __balRowIndex: 1, id_ban_adresse: ids[3] }),
      ]
      return prepareMessage({ id: 'legacy-limit', rows })
    }
    expect(
      enrichMessage(prepare(510), {}).rows[1].ban_enrich_legacy_deprecated_id_address,
    ).toHaveLength(512)
    expect(() => enrichMessage(prepare(511), {})).toThrow(InvalidTargetKeyInput)
  })
  it('bounds exhausted collisions and rejects malformed collision generators', () => {
    const source = [row(), row({ id_ban_adresse: ids[3] }), row({ id_ban_adresse: ids[4] })]
    const generate = vi.fn(() => 'abc123')
    expect(() => assignLegacyDeprecatedIds(source, generate)).toThrow(InvalidTargetKeyInput)
    expect(generate).toHaveBeenCalledTimes(65)
    expect(() => assignLegacyDeprecatedIds(source, () => 'x001')).toThrow(InvalidTargetKeyInput)
  })
})

it('keeps one deprecated legacy ID for mixed-case spellings of all three BAN UUIDs', () => {
  const source = row({
    id_ban_commune: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    id_ban_toponyme: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    id_ban_adresse: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  })
  const mixed = {
    ...source,
    __balRowIndex: 1,
    id_ban_commune: source.id_ban_commune.toUpperCase(),
    id_ban_toponyme: source.id_ban_toponyme.toUpperCase(),
    id_ban_adresse: source.id_ban_adresse.toUpperCase(),
  }
  const rows = [source, mixed]
  const original = structuredClone(rows)
  const result = enrichMessage(prepareMessage({ id: 'legacy-case-fixture', rows }), {}).rows
  for (const kind of ['district', 'toponym', 'address']) {
    expect(
      new Set(result.map((item) => item[`ban_enrich_legacy_deprecated_id_${kind}`])).size,
    ).toBe(1)
  }
  for (const [index, item] of result.entries()) {
    for (const field of ['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse', 'cle_interop']) {
      expect(item[field]).toBe(original[index][field as keyof typeof source])
    }
    expect(item.ban_enrich_retained_cle_interop).toBe(source.cle_interop)
    expect(item).not.toHaveProperty('ban_enrich_deprecated_cle_interop')
  }
  expect(rows).toEqual(original)
})
