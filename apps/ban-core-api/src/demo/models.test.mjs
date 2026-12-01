import { describe, expect, it } from 'vitest'

import { comparison, displayValue, operationTotal } from '../../demo/assets/models.js'

describe('demo comparison', () => {
  it('distinguishes cleared, missing and false values without losing information', () => {
    const rows = comparison(
      { suffix: 'bis', certified: true },
      { suffix: null, certified: false, number: 12 },
    )
    expect(rows.filter((row) => row.changed).map((row) => row.key)).toEqual([
      'suffix',
      'certified',
      'number',
    ])
    expect(displayValue(undefined)).toBe('Non renseigné')
    expect(displayValue(null)).toBe('Aucune valeur')
    expect(displayValue(false)).toBe('Non')
  })

  it('does not report JSON property order as a business difference', () => {
    expect(
      comparison(
        { geometry: { type: 'Point', coordinates: [1, 2] } },
        { geometry: { coordinates: [1, 2], type: 'Point' } },
      )[0].changed,
    ).toBe(false)
  })

  it('preserves array order for positions and represents absent creation references', () => {
    expect(comparison({ positions: [1, 2] }, { positions: [2, 1] })[0].changed).toBe(true)
    expect(comparison(null, { number: 12 })).toEqual([
      { key: 'number', before: undefined, after: 12, changed: true },
    ])
    expect(comparison(null, null)).toEqual([])
  })

  it('totals proposals across object types without treating lines as operations', () => {
    expect(
      operationTotal(
        { address: { create: 1 }, toponym: { create: 1 }, district: { create: 0 } },
        'create',
      ),
    ).toBe(2)
  })
})
