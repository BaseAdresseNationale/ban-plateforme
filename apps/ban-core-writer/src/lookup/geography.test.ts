import { describe, expect, it } from 'vitest'

import { bufferedBounds, coordinates, geography } from './geography.js'

describe('historical lookup geography', () => {
  it('retains the Lambert93 origin and legal DOM projection', () => {
    expect(geography([3, 46.5])).toMatchObject({ lon: 3, lat: 46.5, x: 700000, y: 6600000 })
    expect(geography([-52, 4])).toMatchObject({ x: 388988.67, y: 442194.97 })
  })
  it('retains zero coordinates, historical tile zooms and extent-border neighbor', () => {
    expect(coordinates({ long: '0', lat: 0 })).toEqual([0, 0])
    const result = geography([0, 0])
    expect(result.tiles).toEqual([
      '12/2048/2048',
      '13/4096/4096',
      '14/8192/8192',
      '12/2049/2049',
      '13/4097/4097',
      '14/8193/8193',
    ])
  })
  it('buffers point/line/polygon extents in Lambert93 without producing nonfinite bounds', () => {
    expect(bufferedBounds([[3, 46.5]], 10)).toEqual([2.9999, 46.4999, 3.0001, 46.5001])
    for (const points of [
      [
        [3, 46.5],
        [3.1, 46.5],
      ],
      [
        [3, 46.5],
        [3.1, 46.6],
      ],
    ] as [number, number][][]) {
      const bbox = bufferedBounds(points, 50)
      expect(bbox).toBeDefined()
      if (!bbox) throw new Error('Missing expected bounds')
      expect(bbox[0]).toBeLessThan(3)
      expect(bbox[1]).toBeLessThan(46.5)
      expect(bbox[2]).toBeGreaterThan(3.1)
      expect(bbox.every(Number.isFinite)).toBe(true)
    }
  })
})
