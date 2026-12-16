import { describe, expect, it, vi } from 'vitest'

import { AdministrativeContextUnavailable, enrichAdministrativeContext } from './enrichment.js'
import { administrativeBal, administrativeState, administrativeUpdate } from './test-support.js'

describe('administrative BAL enrichment', () => {
  it('reads one context per district, preserves the message and all multiposition rows', async () => {
    const repository = { read: vi.fn().mockResolvedValue(administrativeState) }
    const result = await enrichAdministrativeContext(JSON.stringify(administrativeBal), repository)
    expect(repository.read).toHaveBeenCalledOnce()
    expect(result.id).toBe(administrativeBal.id)
    expect(result.meta).toEqual(administrativeBal.meta)
    expect(result.rows).toHaveLength(2)
    expect(result.rows[0]).toMatchObject(administrativeBal.rows[0])
    expect(result.rows[0].ban_enrich_administrative_context).toEqual(administrativeUpdate)
    expect(result.rows[1].ban_enrich_administrative_context).toEqual(administrativeUpdate)
    expect(administrativeBal.rows[0]).not.toHaveProperty('ban_enrich_administrative_context')
  })

  it.each([
    undefined,
    { ...administrativeState, active: false },
    { ...administrativeState, cog: '96002' },
    { ...administrativeState, stored: undefined },
    { ...administrativeState, stored: { ...administrativeUpdate, sourceCog: '96002' } },
  ])('blocks missing, inactive and stale required contexts %#', async (state) => {
    await expect(
      enrichAdministrativeContext(administrativeBal, { read: vi.fn().mockResolvedValue(state) }),
    ).rejects.toBeInstanceOf(AdministrativeContextUnavailable)
  })

  it('rejects invalid rows and conflicting COGs without partial output', async () => {
    const repository = { read: vi.fn().mockResolvedValue(administrativeState) }
    for (const rows of [[], [{}], [administrativeBal.rows[0], administrativeBal.rows[0]]]) {
      await expect(
        enrichAdministrativeContext({ ...administrativeBal, rows }, repository),
      ).rejects.toThrow()
    }
    expect(repository.read).not.toHaveBeenCalled()
    const rows = [
      administrativeBal.rows[0],
      { ...administrativeBal.rows[1], commune_insee: '96002' },
    ]
    await expect(
      enrichAdministrativeContext({ ...administrativeBal, rows }, repository),
    ).rejects.toThrow()
  })

  it('keeps a database failure distinct from business unavailability', async () => {
    const failure = new Error('Synthetic database failure')
    await expect(
      enrichAdministrativeContext(administrativeBal, { read: vi.fn().mockRejectedValue(failure) }),
    ).rejects.toBe(failure)
  })

  it('uses one revision across UUID letter cases without altering the input rows', async () => {
    const id = 'aaaaaaaa-1111-4111-8111-111111111101'
    const { districtId: _, ...stored } = administrativeUpdate
    const read = vi.fn().mockResolvedValue({ ...administrativeState, stored })
    const rows = administrativeBal.rows.map((row, i) => ({
      ...row,
      id_ban_commune: i ? id : id.toUpperCase(),
    }))
    const result = await enrichAdministrativeContext({ ...administrativeBal, rows }, { read })
    expect(read).toHaveBeenCalledExactlyOnceWith(id)
    for (const [index, row] of result.rows.entries()) {
      expect(row).toEqual({
        ...rows[index],
        ban_enrich_administrative_context: { ...stored, districtId: id },
      })
    }
    expect(rows[0].id_ban_commune).toBe(id.toUpperCase())
    rows[1].commune_insee = '96002'
    await expect(
      enrichAdministrativeContext({ ...administrativeBal, rows }, { read }),
    ).rejects.toThrow('Inconsistent district COG')
  })
})
