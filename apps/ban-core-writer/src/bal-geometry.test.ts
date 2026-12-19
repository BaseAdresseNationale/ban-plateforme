import { describe, expect, it } from 'vitest'

import { balGeometry } from './bal-geometry.js'

describe('BAL geometry ingestion', () => {
  it('retains existing overseas BAL imports without requiring a new projection field', () => {
    expect(
      balGeometry({ commune_insee: '97101', long: '-61.5', lat: '16', x: '660000', y: '1770000' })
        .legalMapProjection?.system,
    ).toBe('EPSG:5490')
    expect(
      balGeometry({
        commune_insee: '98701',
        long: '-149.5',
        lat: '-17.5',
        x: '230000',
        y: '8060000',
      }).legalMapProjection?.system,
    ).toBe('EPSG:3297')
  })

  it('preserves supplied coordinates in both mainland and New Caledonian references', () => {
    const row = {
      long: '166.123456789',
      lat: '-22.123456789',
      x: '400123.456',
      y: '200123.456',
      commune_insee: '98801',
    }
    expect(balGeometry(row)).toEqual({
      type: 'Point',
      coordinates: [166.123456789, -22.123456789],
      legalMapProjection: {
        system: 'EPSG:3163',
        systemName: 'RGNC91-93 / Lambert NC',
        coordinates: [400123.456, 200123.456],
      },
    })
    expect(balGeometry({ ...row, commune_insee: '96001' }).legalMapProjection?.system).toBe(
      'EPSG:2154',
    )
    expect(
      balGeometry({ ...row, ban_enrich_coordinate_system: 'EPSG:10314' }).legalMapProjection
        ?.system,
    ).toBe('EPSG:10314')
  })

  it('does not turn absent coordinates into zero or assume an ambiguous reference', () => {
    const row = { long: 2, lat: 48, commune_insee: '96001' }
    expect(balGeometry({})).toEqual({ type: 'Point', coordinates: [undefined, undefined] })
    expect(balGeometry(row)).not.toHaveProperty('legalMapProjection')
    expect(() => balGeometry({ ...row, x: 1 })).toThrow('Missing')
    expect(() => balGeometry({ ...row, long: '  ' })).toThrow('Missing')
    expect(() => balGeometry({ ...row, x: 1, y: 2, commune_insee: '98701' })).toThrow('explicit')
  })
})
