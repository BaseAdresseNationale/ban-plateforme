import { describe, expect, it, vi } from 'vitest'

import { InvalidPostalMessage, createPostalEnricher, parsePostalMessage } from './enrichment.js'
import { PostalError, createPostalLookup } from './lookup.js'

const content = () => ({
  id: 'postal-fictional-bal',
  meta: { filename: 'fictive.csv', parsedAt: '2026-01-01T00:00:00Z' },
  rows: [{ __balRowIndex: 0, commune_insee: '96001', numero: '12', long: '0', lat: '46' }],
})
const result = {
  code_postal: '96001',
  libelle_acheminement: 'COMMUNE FICTIVE',
  libelles_acheminement: { '96001': 'COMMUNE FICTIVE' },
}

describe('postal BAL enrichment', () => {
  it('uses the existing lookup, preserves metadata and treats longitude zero as a position', async () => {
    const input = content()
    const before = structuredClone(input)
    const lookup = vi.fn().mockResolvedValue(result)
    const enriched = await createPostalEnricher(lookup)(JSON.stringify(input))
    expect(lookup).toHaveBeenCalledExactlyOnceWith({
      inseeCom: '96001',
      position: { long: 0, lat: 46 },
    })
    expect(enriched).toMatchObject({
      ...input,
      rows: [
        {
          ...input.rows[0],
          ban_enrich_postal: {
            status: 'matched',
            codes: ['96001'],
            labels: { '96001': 'COMMUNE FICTIVE' },
          },
        },
      ],
    })
    expect(input).toEqual(before)
    expect(await createPostalEnricher(lookup)(input)).toEqual(enriched)
  })

  it('keeps commune code arrays and their paired labels without selecting a random code', async () => {
    const lookup = createPostalLookup(async () => ({
      available: true,
      matches: [
        { code: '96002', label: 'SECTEUR FICTIF B' },
        { code: '96001', label: 'SECTEUR FICTIF A' },
      ],
    }))
    const enriched = await createPostalEnricher(lookup)({
      id: 'fictional-commune-only',
      rows: [{ __balRowIndex: 3, commune_insee: '96001' }],
    })
    expect(enriched.rows[0].ban_enrich_postal).toEqual({
      status: 'matched',
      codes: ['96001', '96002'],
      labels: { '96001': 'SECTEUR FICTIF A', '96002': 'SECTEUR FICTIF B' },
    })
  })

  it.each([
    [' 2.5 ', ' 46 ', { long: 2.5, lat: 46 }],
    [1e-7, -1e-7, { long: 1e-7, lat: -1e-7 }],
    [' ', ' ', undefined],
  ] as const)('normalizes coordinates for lookup only %#', async (long, lat, position) => {
    const lookup = vi.fn().mockResolvedValue(result)
    const row = { ...content().rows[0], long, lat }
    const enriched = await createPostalEnricher(lookup)({ ...content(), rows: [row] })
    expect(lookup).toHaveBeenCalledExactlyOnceWith({
      inseeCom: '96001',
      ...(position && { position }),
    })
    expect(enriched.rows[0]).toMatchObject(row)
  })

  it('uses the commune for empty CSV coordinates without rewriting the BAL row', async () => {
    const lookup = vi.fn().mockResolvedValue(result)
    const row = { ...content().rows[0], commune_insee: ' 96001 ', long: '', lat: '' }
    const enriched = await createPostalEnricher(lookup)({ ...content(), rows: [row] })
    expect(lookup).toHaveBeenCalledExactlyOnceWith({ inseeCom: '96001' })
    expect(enriched.rows[0]).toMatchObject(row)
  })

  it.each([
    [404, 'not-found'],
    [409, 'ambiguous'],
  ] as const)(
    'records %i as a completed lookup with an explicit business result',
    async (status, state) => {
      const enriched = await createPostalEnricher(async () => {
        throw new PostalError(status, 'fictional business result')
      })(content())
      expect(enriched.rows[0].ban_enrich_postal).toEqual({ status: state, codes: [], labels: {} })
    },
  )

  it.each([new PostalError(503, 'unavailable'), new Error('private database details')])(
    'never reports a technical failure as an absent result',
    async (error) => {
      await expect(
        createPostalEnricher(async () => {
          throw error
        })(content()),
      ).rejects.toBe(error)
    },
  )

  it('preserves separate position rows and produces no partial result after a later row fails', async () => {
    const input = content()
    input.rows.push({ ...input.rows[0], __balRowIndex: 1 })
    const lookup = vi.fn().mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('offline'))
    await expect(createPostalEnricher(lookup)(input)).rejects.toThrow('offline')
    expect(input.rows[0]).not.toHaveProperty('ban_enrich_postal')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it.each([
    null,
    {},
    '{broken',
    { id: 'fictive', rows: [] },
    { id: 'fictive', rows: [{}] },
    { id: 'fictive', meta: [], rows: [{ __balRowIndex: 0, commune_insee: '96001' }] },
    { id: 'fictive', rows: [{ __balRowIndex: -1, commune_insee: '96001' }] },
    { id: 'fictive', rows: [{ __balRowIndex: 0, commune_insee: '96001', long: 2 }] },
    { id: 'fictive', rows: [{ __balRowIndex: 0, commune_insee: '96001', long: '', lat: '46' }] },
    { id: 'fictive', rows: [{ __balRowIndex: 0, long: '2', lat: '46' }] },
    { id: 'fictive', rows: [{ __balRowIndex: 0, commune_insee: '96001', long: NaN, lat: 46 }] },
    {
      id: 'fictive',
      rows: [
        { __balRowIndex: 0, commune_insee: '96001' },
        { __balRowIndex: 0, commune_insee: '96001' },
      ],
    },
  ])('rejects invalid input before reading references %#', async (input) => {
    const lookup = vi.fn()
    await expect(createPostalEnricher(lookup)(input)).rejects.toBeInstanceOf(InvalidPostalMessage)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('validates every row before beginning any lookup', () => {
    const input = content()
    input.rows.push({ ...input.rows[0], commune_insee: 'invalid', __balRowIndex: 1 })
    expect(() => parsePostalMessage(input)).toThrow(InvalidPostalMessage)
  })
})
