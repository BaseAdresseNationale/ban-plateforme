import { describe, expect, it, vi } from 'vitest'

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
  it('keeps identifiers, translated labels and accumulated raw coordinates', () => {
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
        geometry: expect.objectContaining({ coordinates: ['2.5', '48.5'] }),
      }),
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: ['3', '48.5'] }),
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
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const fallback = getBanObjectsFromBalRows([{ ...row, commune_insee: '96001' }], 'fra', false)
      expect(Object.keys(fallback.addresses)).toEqual(['no-id-address--96001--VOIE_FICTIVE--0'])
      const toponymOnly = getBanObjectsFromBalRows(
        [{ ...row, commune_insee: '96001', numero: '99999' }],
        'fra',
        false,
      )
      expect(Object.keys(toponymOnly.addresses)).toEqual([])
      expect(Object.keys(toponymOnly.commonToponyms)).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })
})
