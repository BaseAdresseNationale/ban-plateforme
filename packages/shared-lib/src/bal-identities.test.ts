import { describe, expect, it } from 'vitest'

import { canonicalBanUuid, getBalObjectIds, hasCompleteBanIds } from './bal-identities.js'

const ids = {
  id_ban_commune: '00000000-0000-4000-8000-000000000001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
  id_ban_adresse: '00000000-0000-4000-8000-000000000003',
}

describe('existing BAL object identities shared with target-key', () => {
  it('uses UUIDs independently of positions and interop keys', () => {
    const source = { ...ids, numero: 12, cle_interop: '96001_a001_00012' }
    expect(getBalObjectIds(source)).toEqual({
      idDistrict: ids.id_ban_commune,
      idCommonToponym: ids.id_ban_toponyme,
      idAddress: ids.id_ban_adresse,
    })
    expect(getBalObjectIds({ ...source, cle_interop: '96001_b002_00012', long: 1 })).toEqual(
      getBalObjectIds(source),
    )
  })
  it('keeps the explicit writer fallback, including normalization and suffix spelling', () => {
    expect(
      getBalObjectIds(
        { commune_insee: '96001', voie_nom: '  Voie de la Côte ', numero: '12', suffixe: 'BIS' },
        false,
      ),
    ).toEqual({
      idDistrict: 'no-id-district--96001',
      idCommonToponym: 'no-id-toponym--96001--VOIE_DE_LA_COTE',
      idAddress: 'no-id-address--96001--VOIE_DE_LA_COTE--12-BIS',
    })
  })
  it('recognizes 99999 as a toponym without an address, including an extraneous UUID', () => {
    const row = { ...ids, numero: '99999', id_ban_adresse: undefined }
    expect(hasCompleteBanIds([row])).toBe(true)
    expect(getBalObjectIds({ ...row, id_ban_adresse: ids.id_ban_adresse })).not.toHaveProperty(
      'idAddress',
    )
    expect(
      getBalObjectIds({ voie_nom: 'Lieu fictif', commune_insee: '96001', numero: 99999 }, false),
    ).not.toHaveProperty('idAddress')
  })
  it('requires an address UUID for zero and keeps fallback selection explicit', () => {
    expect(hasCompleteBanIds([{ ...ids, numero: 0 }])).toBe(true)
    expect(hasCompleteBanIds([{ ...ids, numero: 0, id_ban_adresse: undefined }])).toBe(false)
    expect(hasCompleteBanIds([{ ...ids, id_ban_toponyme: undefined, numero: 12 }])).toBe(false)
  })
})

it.each([undefined, null, ''])('keeps the existing no-number UUID mode for %s', (numero) => {
  const row = { ...ids, numero, id_ban_adresse: undefined }
  expect(hasCompleteBanIds([row])).toBe(true)
  expect(getBalObjectIds(row)).toEqual({
    idDistrict: ids.id_ban_commune,
    idCommonToponym: ids.id_ban_toponyme,
  })
})

describe('historical case-insensitive BAN UUID identities', () => {
  const canonical = {
    id_ban_commune: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    id_ban_toponyme: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    id_ban_adresse: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  }
  it.each(['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse'] as const)(
    'groups two spellings of %s without changing the source row',
    (field) => {
      const lower = { ...canonical, numero: 12 }
      const mixed = { ...lower, [field]: lower[field].toUpperCase() }
      const original = { ...mixed }
      expect(getBalObjectIds(mixed)).toEqual(getBalObjectIds(lower))
      expect(mixed).toEqual(original)
    },
  )
})

it('canonicalizes only valid UUID spellings and leaves other identifiers and fallback unchanged', () => {
  const uuid = 'abcdefab-abcd-4abc-8abc-abcdefabcdef'
  expect(canonicalBanUuid(uuid.toUpperCase())).toBe(uuid)
  expect(canonicalBanUuid(uuid)).toBe(uuid)
  for (const identifier of [
    '96001_A001_00012',
    'no-id-address--96001--VOIE--12-BIS',
    'ABCDEFAB-ABCD-4ABC-8ABC-ABCDEFABCDEG',
    ' synthetic UUID ',
    '',
  ]) {
    expect(canonicalBanUuid(identifier)).toBe(identifier)
  }
  expect(
    getBalObjectIds({
      id_ban_commune: 'Synthetic-District',
      id_ban_toponyme: 'Synthetic-Toponym',
      id_ban_adresse: 'Synthetic-Address',
      numero: 12,
    }),
  ).toEqual({
    idDistrict: 'Synthetic-District',
    idCommonToponym: 'Synthetic-Toponym',
    idAddress: 'Synthetic-Address',
  })
  expect(
    getBalObjectIds(
      {
        id_ban_commune: uuid.toUpperCase(),
        commune_insee: '96001',
        voie_nom: 'Voie fictive',
        numero: 12,
        suffixe: 'BIS',
      },
      false,
    ),
  ).toEqual({
    idDistrict: 'no-id-district--96001',
    idCommonToponym: 'no-id-toponym--96001--VOIE_FICTIVE',
    idAddress: 'no-id-address--96001--VOIE_FICTIVE--12-BIS',
  })
})
