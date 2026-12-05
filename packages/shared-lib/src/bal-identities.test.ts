import { describe, expect, it } from 'vitest'

import { getBalObjectIds, hasCompleteBanIds } from './bal-identities.js'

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
