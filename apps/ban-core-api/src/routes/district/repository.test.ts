import { describe, expect, it, vi } from 'vitest'

import {
  createDistrictReadRepository,
  districtByIdQuery,
  districtCountsQuery,
  districtsByCogQuery,
} from './repository.js'

const id = '00000000-0000-4000-8000-000000096001'
const date = new Date('2026-01-03T10:00:00Z')
const row = {
  id,
  labels: [{ isoCode: 'fra', value: 'Commune fictive' }],
  updateDate: date,
  isActive: false,
  meta: { insee: { cog: '96001' } },
  hasRangeValidity: true,
  lastRecordDate: date,
  config: { certificate: 'ALL' },
  range_validity: 'internal range',
  futureInternalColumn: 'private',
}

describe('district read repository', () => {
  it('returns an inactive district without configuration, range or internal columns', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [row] })
    const result = await createDistrictReadRepository({ query }).findById(id)
    expect(query).toHaveBeenCalledWith(districtByIdQuery, [id])
    expect(result).toEqual({
      id,
      labels: row.labels,
      updateDate: date,
      isActive: false,
      meta: row.meta,
      lastRecordDate: date,
    })
    expect(districtByIdQuery).not.toContain('"isActive" = true')
    expect(districtByIdQuery).not.toContain('d.*')
    expect(districtByIdQuery).toContain('NOT isempty(d.range_validity)')
  })

  it('distinguishes an absent range from a range with an unbounded lower date', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ ...row, hasRangeValidity: false, lastRecordDate: null }] })
      .mockResolvedValueOnce({ rows: [{ ...row, lastRecordDate: null }] })
    const repository = createDistrictReadRepository({ query })
    expect(await repository.findById(id)).not.toHaveProperty('lastRecordDate')
    expect(await repository.findById(id)).toHaveProperty('lastRecordDate', null)
  })

  it('returns undefined for an unknown UUID and an empty array for an unknown COG', async () => {
    const repository = createDistrictReadRepository({
      query: vi.fn().mockResolvedValue({ rows: [] }),
    })
    expect(await repository.findById(id)).toBeUndefined()
    expect(await repository.findByCog('96001')).toEqual([])
  })

  it('keeps main/delegated districts in database order and binds COG as a parameter', async () => {
    const second = { ...row, id: '00000000-0000-4000-8000-000000096002', isActive: true }
    const query = vi.fn().mockResolvedValue({ rows: [second, row] })
    const injected = "96001' OR true --"
    const result = await createDistrictReadRepository({ query }).findByCog(injected)
    expect(query).toHaveBeenCalledWith(districtsByCogQuery, [injected])
    expect(districtsByCogQuery).not.toContain(injected)
    expect(districtsByCogQuery).toContain("'{insee,cog}' = $1 OR d.meta #>> '{insee,mainCog}' = $1")
    expect(districtsByCogQuery).toContain('ORDER BY d."isActive" DESC')
    expect(districtsByCogQuery).toContain("'{insee,isMain}')::boolean DESC")
    expect(districtsByCogQuery).toContain("d.labels[1] #>> '{value}' ASC")
    expect(result.map((district) => district.id)).toEqual([second.id, id])
  })

  it('propagates database failures for the HTTP handler to sanitize', async () => {
    const repository = createDistrictReadRepository({
      query: vi.fn().mockRejectedValue(new Error('SQL private')),
    })
    await expect(repository.findById(id)).rejects.toThrow('SQL private')
    await expect(repository.findByCog('96001')).rejects.toThrow('SQL private')
  })
  it('counts only active children and keeps numeric zero values', async () => {
    const query = vi
      .fn()
      .mockResolvedValue({ rows: [{ districtID: id, commonToponymCount: '0', addressCount: '2' }] })
    const result = await createDistrictReadRepository({ query }).findCounts(id)
    expect(query).toHaveBeenCalledWith(districtCountsQuery, [id])
    expect(result).toEqual({ districtID: id, commonToponymCount: 0, addressCount: 2 })
    expect(districtCountsQuery).toContain('t."isActive" = true')
    expect(districtCountsQuery).toContain('a."isActive" = true')
    expect(districtCountsQuery).not.toContain('d."isActive" = true')
  })

  it('returns no counts when the district does not exist', async () => {
    const repository = createDistrictReadRepository({
      query: vi.fn().mockResolvedValue({ rows: [] }),
    })
    expect(await repository.findCounts(id)).toBeUndefined()
  })
  it('keeps the requested UUID spelling in count responses instead of the canonical database value', async () => {
    const query = vi
      .fn()
      .mockResolvedValue({ rows: [{ districtID: id, commonToponymCount: '1', addressCount: '2' }] })
    const repository = createDistrictReadRepository({ query })
    for (const requested of [
      id.replaceAll('-', ''),
      `{${id}}`,
      'AAAAAAAA-0000-4000-8000-000000096010',
    ]) {
      expect(await repository.findCounts(requested)).toEqual({
        districtID: requested,
        commonToponymCount: 1,
        addressCount: 2,
      })
      expect(query).toHaveBeenLastCalledWith(districtCountsQuery, [requested])
    }
  })
})
