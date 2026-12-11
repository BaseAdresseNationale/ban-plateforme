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

  it('uses the existing BAL conventions for overseas departments and regional UTM zones', () => {
    for (const [cog, system] of [
      ['97101', 'EPSG:5490'],
      ['97201', 'EPSG:5490'],
      ['97301', 'EPSG:2972'],
      ['97401', 'EPSG:2975'],
      ['97501', 'EPSG:4467'],
      ['97601', 'EPSG:4471'],
      ['97701', 'EPSG:5490'],
      ['97801', 'EPSG:5490'],
    ])
      expect(balCoordinateSystem(cog).system).toBe(system)
    expect(balCoordinateSystem('98701', undefined, [-151, -17]).system).toBe('EPSG:3296')
    expect(balCoordinateSystem('98701', undefined, [-149, -17]).system).toBe('EPSG:3297')
    expect(balCoordinateSystem('98701', undefined, [-140, -17]).system).toBe('EPSG:3298')
    expect(balCoordinateSystem('98701', undefined, [-135, -20]).system).toBe('EPSG:3299')
    expect(balCoordinateSystem('98613', undefined, [-176.2, -13.3]).system).toBe('EPSG:2988')
    expect(() => balCoordinateSystem('98611', undefined, [-178, -14])).toThrow('explicit')
  })

  it('refuses ambiguous or unsupported references', () => {
    expect(() => balCoordinateSystem('98701')).toThrow('explicit')
    expect(() => coordinateSystem('Lambert84')).toThrow('Unrecognized')
    expect(() => balCoordinateSystem('98801', 'EPSG:4326')).toThrow('projected')
  })
})
