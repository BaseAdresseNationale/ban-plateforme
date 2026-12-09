import { describe, expect, it } from 'vitest'

import { balCoordinateSystem, coordinateSystem } from './coordinate-systems.js'

describe('coordinate reference identification', () => {
  it('identifies conventional metropolitan and New Caledonian BAL coordinates', () => {
    expect(balCoordinateSystem('96001')).toEqual({
      system: 'EPSG:2154',
      systemName: 'Lambert-93',
    })
    expect(balCoordinateSystem('98801').system).toBe('EPSG:3163')
    expect(balCoordinateSystem('2A001').system).toBe('EPSG:2154')
  })

  it('preserves explicit reference realizations instead of upgrading their datum', () => {
    expect(balCoordinateSystem('98801', 'EPSG:10314').systemName).toBe('RGNC15 / Lambert NC15')
    expect(balCoordinateSystem('97101', 'EPSG:4559').system).toBe('EPSG:4559')
    expect(balCoordinateSystem('97601', 'EPSG:4471').system).toBe('EPSG:4471')
    expect(coordinateSystem('WGS84').system).toBe('EPSG:4326')
  })

  it('refuses ambiguous or unsupported references', () => {
    expect(() => balCoordinateSystem('98701')).toThrow('explicit')
    expect(() => balCoordinateSystem('97101')).toThrow('explicit')
    expect(() => coordinateSystem('Lambert84')).toThrow('Unrecognized')
    expect(() => balCoordinateSystem('98801', 'EPSG:4326')).toThrow('projected')
  })
})
