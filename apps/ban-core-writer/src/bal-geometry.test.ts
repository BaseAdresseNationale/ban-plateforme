import { describe, expect, it } from 'vitest'

import { balGeometry } from './bal-geometry.js'

describe('BAL geometry ingestion', () => {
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
    expect(balGeometry(row)).not.toHaveProperty('legalMapProjection')
    expect(() => balGeometry({ ...row, x: 1 })).toThrow('Missing')
    expect(() => balGeometry({ ...row, x: 1, y: 2, commune_insee: '98701' })).toThrow('explicit')
  })
})
