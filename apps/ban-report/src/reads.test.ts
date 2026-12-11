import { describe, expect, it, vi } from 'vitest'

import { createReportReader, errorsQuery, legacyCog, readLimit, warningsQuery } from './reads.js'

describe('historic revision reads', () => {
  it('uses the historic commune shape and does not invent an unknown commune', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [{ id: 'fictional', districtName: ' Commune fictive ', status: 'warning' }],
      })
    const reader = createReportReader({ query })
    expect(await reader.commune('2A999', 10)).toBeNull()
    expect(await reader.commune('2A999', 10)).toEqual({
      commune: { code: '2A999', nom: 'Commune fictive' },
      revisions_recentes: [
        { id: 'fictional', districtName: ' Commune fictive ', status: 'warning' },
      ],
    })
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('WHERE cog=$1'), ['2A999', 10])
  })
  it('parameterizes limits and preserves the historical status projections', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] }),
      reader = createReportReader({ query })
    expect(await reader.errors(50)).toEqual([])
    expect(await reader.warnings(1000)).toEqual([])
    expect(query.mock.calls).toEqual([
      [errorsQuery, [50]],
      [warningsQuery, [1000]],
    ])
    expect(errorsQuery).toContain("status IN ('error','warning','success')")
  })
  it('preserves defaults and bounds and rejects malformed limits before SQL', () => {
    expect(readLimit(undefined, 10, 100)).toBe(10)
    expect(readLimit('0', 10, 100)).toBe(10)
    expect(readLimit('100', 10, 100)).toBe(100)
    for (const value of ['-1', '1.5', 'Infinity', 'NaN', 'abc', '101', ['1']])
      expect(() => readLimit(value, 10, 100)).toThrow()
    expect(legacyCog('2A999')).toBe(true)
    expect(legacyCog('96001')).toBe(false)
  })
})
