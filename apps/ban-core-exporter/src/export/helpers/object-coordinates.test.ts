import { describe, expect, it } from 'vitest'

import { objectCoordinates, objectPositions } from './object-coordinates.js'

describe('publication coordinates', () => {
  it('retains supplied x/y and rounds each unit consistently without mutating storage', () => {
    const input = {
      type: 'Point',
      coordinates: ['3.123456789', '46.123456789'],
      legalMapProjection: { system: 'EPSG:2154', coordinates: ['712345.678', '6601234.567'] },
    }
    const original = structuredClone(input)
    const result = objectCoordinates(input)
    expect(result).toEqual([
      { system: 'EPSG:4326', systemName: 'WGS84', x: 3.1234568, y: 46.1234568 },
      { system: 'EPSG:2154', systemName: 'Lambert-93', x: 712345.68, y: 6601234.57 },
    ])
    expect(input).toEqual(original)
    expect(objectCoordinates(result)).toEqual(result)
  })

  it('keeps the coordinate representations attached to their own physical position', () => {
    const positions = [
      {
        type: 'entrance',
        geometry: {
          type: 'Point',
          coordinates: [166, -22],
          legalMapProjection: { system: 'EPSG:3163', coordinates: [400000, 200000] },
        },
      },
      { type: 'building', geometry: { type: 'Point', coordinates: [166.1, -22.1] } },
    ]
    const published = objectPositions(positions)
    expect(published[0].coordinates).toHaveLength(2)
    expect(published[0].coordinates[1].systemName).toBe('RGNC91-93 / Lambert NC')
    expect(published[1].coordinates).toHaveLength(1)
    expect(objectCoordinates(null)).toBeNull()
    expect(
      objectPositions([{ type: 'entrée', geometry: { type: 'Point', coordinates: [2, 48] } }])[0]
        .type,
    ).toBe('entrance')
  })

  it('rejects partial, out-of-range, duplicate or unidentifiable coordinates', () => {
    for (const coordinates of [[], [2], [181, 48], [2, 91], ['', 48], [2, null]]) {
      expect(() => objectCoordinates({ type: 'Point', coordinates })).toThrow()
    }
    expect(() => objectPositions([{ type: 'entrance', geometry: null }])).toThrow()
    expect(() =>
      objectCoordinates({
        type: 'Point',
        coordinates: [2, 48],
        legalMapProjection: { system: 'unknown', coordinates: [1, 2] },
      }),
    ).toThrow()
    const point = { system: 'EPSG:4326', x: 2, y: 48 }
    expect(() => objectCoordinates([point, point])).toThrow('Duplicate')
    expect(() =>
      objectCoordinates({
        type: 'Point',
        coordinates: [2, 48],
        legalMapProjection: { system: 'WGS84', coordinates: [2, 48] },
      }),
    ).toThrow('Duplicate')
  })
})
