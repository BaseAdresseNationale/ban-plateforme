import { describe, expect, it } from 'vitest'

import { getBanObjectsFromBalRows } from './helper.js'

const row = {
  id_ban_commune: 'district',
  id_ban_toponyme: 'toponym',
  id_ban_adresse: 'address',
  commune_nom: 'Commune fictive',
  voie_nom: 'Voie fictive',
  numero: '0',
  long: '2.5',
  lat: '48.5',
}

describe('BAL object construction', () => {
  it('keeps identifiers, translated labels and accumulated coordinates', () => {
    const result = getBanObjectsFromBalRows(
      [row, { ...row, voie_nom_bre: 'Hent', long: '3' }],
      'fra',
    )
    expect(Object.keys(result.districts)).toEqual(['district'])
    expect(Object.keys(result.commonToponyms)).toEqual(['toponym'])
    expect(Object.keys(result.addresses)).toEqual(['address'])
    expect(result.commonToponyms.toponym.labels).toEqual([
      { isoCode: 'fra', value: 'Voie fictive' },
      { isoCode: 'bre', value: 'Hent' },
    ])
    expect(result.addresses.address.positions).toEqual([
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: [2.5, 48.5] }),
      }),
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: [3, 48.5] }),
      }),
    ])
    expect(result.addresses.address.number).toBe('0')
    expect(result.addresses.address.certified).toBe(false)
  })

  it('rejects a translated label with a non-string value', () => {
    expect(() => getBanObjectsFromBalRows([{ ...row, voie_nom_bre: {} }], 'fra')).toThrow(
      'Expected a BAL label string',
    )
  })

  it('preserves fallback identifiers and the toponym-only sentinel', () => {
    const fallback = getBanObjectsFromBalRows([{ ...row, commune_insee: '96001' }], 'fra', false)
    expect(Object.keys(fallback.addresses)).toEqual(['no-id-address--96001--VOIE_FICTIVE--0'])
    const toponymOnly = getBanObjectsFromBalRows(
      [{ ...row, commune_insee: '96001', numero: '99999' }],
      'fra',
      false,
    )
    expect(Object.keys(toponymOnly.addresses)).toEqual([])
    expect(Object.keys(toponymOnly.commonToponyms)).toHaveLength(1)
  })
  it.each([
    { numero: '0', addresses: 1 },
    { numero: '12', addresses: 1 },
    { numero: '99999', addresses: 0 },
    { numero: '0x1869F', addresses: 0 },
    { numero: ' \t+0X1869f', addresses: 0 },
    { numero: '099999', addresses: 0 },
    { numero: '99999suffix', addresses: 0 },
    { numero: '0b11', addresses: 1 },
  ])('preserves fallback address classification for $numero', ({ numero, addresses }) => {
    const result = getBanObjectsFromBalRows(
      [{ ...row, commune_insee: '96001', numero }],
      'fra',
      false,
    )
    expect(Object.keys(result.addresses)).toHaveLength(addresses)
  })
})

describe('BAL object conversion', () => {
  it('retains projected coordinates for both the toponym and the address positions', () => {
    const row = {
      id_ban_commune: '11111111-1111-4111-8111-111111111111',
      id_ban_toponyme: '22222222-2222-4222-8222-222222222222',
      id_ban_adresse: '33333333-3333-4333-8333-333333333333',
      commune_insee: '98801',
      commune_nom: 'Commune fictive',
      voie_nom: 'Rue fictive',
      numero: '10',
      long: '166.1',
      lat: '-22.1',
      x: '400123.456',
      y: '200123.456',
    }
    const result = getBanObjectsFromBalRows([row], 'fra')
    const geometry = result.addresses[row.id_ban_adresse].positions?.[0].geometry
    expect(geometry?.legalMapProjection).toEqual({
      system: 'EPSG:3163',
      systemName: 'RGNC91-93 / Lambert NC',
      coordinates: [400123.456, 200123.456],
    })
    expect(result.commonToponyms[row.id_ban_toponyme].geometry).toEqual(geometry)
  })
})
