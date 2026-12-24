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
    { ...administrativeState, cog: null },
  ])('blocks missing, inactive and unreferenced districts %#', async (state) => {
    await expect(
      enrichAdministrativeContext(administrativeBal, { read: vi.fn().mockResolvedValue(state) }),
    ).rejects.toBeInstanceOf(AdministrativeContextUnavailable)
  })

  it.each([
    undefined,
    { ...administrativeUpdate, sourceCog: '96002' },
    { ...administrativeUpdate, revision: undefined },
  ])('omits absent or stale contexts and ignores CSV context values %#', async (stored) => {
    const read = vi.fn().mockResolvedValue({ ...administrativeState, stored })
    const rows = administrativeBal.rows.map((row) => ({
      ...row,
      ban_enrich_administrative_context: administrativeUpdate,
      ban_enrich_main_cog: '96002',
      ban_enrich_is_main_cog: 'false',
    }))
    await expect(
      enrichAdministrativeContext({ ...administrativeBal, rows }, { read }),
    ).resolves.toEqual(administrativeBal)
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    [' 96001 ', '96001'],
    ['2a001', '2A001'],
  ])('lets a fallback row %s proceed without fabricated context', async (input, expected) => {
    const read = vi.fn()
    const row = { ...administrativeBal.rows[0], id_ban_commune: '', commune_insee: input }
    const rows = [{ ...row, ban_enrich_administrative_context: { revision: 1 } }]
    await expect(
      enrichAdministrativeContext({ ...administrativeBal, rows }, { read }),
    ).resolves.toEqual({
      ...administrativeBal,
      rows: [{ ...row, commune_insee: expected }],
    })
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps mixed rows in order and rejects malformed district IDs before reading', async () => {
    const read = vi.fn().mockResolvedValue(administrativeState)
    const { id_ban_commune: _, ...fallback } = administrativeBal.rows[1]
    const rows = [administrativeBal.rows[0], fallback]
    const input = { ...administrativeBal, rows }
    const invalid = { ...fallback, id_ban_commune: 'invalid' }
    await expect(
      enrichAdministrativeContext({ ...input, rows: [rows[0], invalid] }, { read }),
    ).rejects.toThrow('Invalid administrative')
    expect(read).not.toHaveBeenCalled()
    const result = await enrichAdministrativeContext(input, { read })
    expect(result.rows).toEqual([
      { ...rows[0], ban_enrich_administrative_context: administrativeUpdate },
      fallback,
    ])
    expect(read).toHaveBeenCalledOnce()
  })

  it('rejects invalid rows and invalid fallback codes without partial output', async () => {
    const repository = { read: vi.fn().mockResolvedValue(administrativeState) }
    for (const rows of [[], [{}], [administrativeBal.rows[0], administrativeBal.rows[0]]]) {
      await expect(
        enrichAdministrativeContext({ ...administrativeBal, rows }, repository),
      ).rejects.toThrow()
    }
    expect(repository.read).not.toHaveBeenCalled()
    const rows = [
      administrativeBal.rows[0],
      { ...administrativeBal.rows[1], id_ban_commune: '', commune_insee: 'invalid' },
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
    const corrected = await enrichAdministrativeContext({ ...administrativeBal, rows }, { read })
    expect(corrected).toEqual(result)
    expect(rows[1].commune_insee).toBe('96002')
  })

  it('uses the official code even without a current context or a usable CSV code', async () => {
    const read = vi.fn().mockResolvedValue({ ...administrativeState, cog: '96002' })
    const rows = administrativeBal.rows.map((row, i) => ({
      ...row,
      commune_insee: i ? '' : '96001',
    }))
    const result = await enrichAdministrativeContext({ ...administrativeBal, rows }, { read })
    expect(read).toHaveBeenCalledOnce()
    expect(result.rows).toEqual(rows.map((row) => ({ ...row, commune_insee: '96002' })))
  })
})
