import { describe, expect, it } from 'vitest'

import { getCoordinates } from './coordinates.js'

describe('BAL gazetteer coordinates', () => {
  it('converts CSV cells to numbers', () => {
    expect(getCoordinates({ long: '2.5', lat: '48.5' })).toEqual({ lon: 2.5, lat: 48.5 })
  })
  it('preserves numeric coordinates', () => {
    expect(getCoordinates({ long: 2.5, lat: 48.5 })).toEqual({ lon: 2.5, lat: 48.5 })
  })
  it('preserves existing absent-cell handling and CSV zero', () => {
    expect(getCoordinates({})).toBeNull()
    expect(getCoordinates({ long: '', lat: '48' })).toBeNull()
    expect(getCoordinates({ long: 0, lat: 48 })).toBeNull()
    expect(getCoordinates({ long: '0', lat: '48' })).toEqual({ lon: 0, lat: 48 })
  })
  it('rejects invalid coordinates before calling the gazetteer', () => {
    expect(() => getCoordinates({ long: 'invalid', lat: '48' })).toThrow('Invalid BAL coordinates')
    expect(() => getCoordinates({ long: Infinity, lat: 48 })).toThrow('Invalid BAL coordinates')
    expect(() => getCoordinates({ long: ' ', lat: '48' })).toThrow('Invalid BAL coordinates')
    expect(() => getCoordinates({ long: '2', lat: '\t' })).toThrow('Invalid BAL coordinates')
  })
})
