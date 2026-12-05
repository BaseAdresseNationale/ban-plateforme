import { describe, expect, it, vi } from 'vitest'

import { prepareEnrichmentRequest } from './orchestrate.js'

const source = () => ({
  id: 'synthetic-source',
  rows: [{ __balRowIndex: 0, commune_insee: '96001', numero: 12 }],
})
describe('deterministic orchestration metadata', () => {
  it('preserves metadata and adds only a stable source fingerprint', () => {
    const input = {
      ...source(),
      meta: {
        filename: 'synthetic.csv',
        idRevision: 'synthetic-revision',
        orchestratedAt: '2026-01-01T00:00:00Z',
      },
    }
    const result = prepareEnrichmentRequest(input)
    expect(result.meta).toMatchObject(input.meta)
    expect(result.meta.enrichmentSourceHash).toMatch(/^[a-f0-9]{64}$/)
    expect(input.meta).not.toHaveProperty('enrichmentSourceHash')
  })
  it('replays the same id and rows identically across clocks, including absent metadata', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01'))
      const first = prepareEnrichmentRequest(source())
      vi.setSystemTime(new Date('2026-02-01'))
      expect(prepareEnrichmentRequest(source())).toEqual(first)
      expect(first.meta).not.toHaveProperty('orchestratedAt')
    } finally {
      vi.useRealTimers()
    }
  })
  it('canonicalizes only valid BAN UUIDs before fingerprinting without mutating the source', () => {
    const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const row = {
      ...source().rows[0],
      id_ban_commune: uuid.toUpperCase(),
      id_ban_toponyme: uuid.toUpperCase(),
      id_ban_adresse: uuid.toUpperCase(),
      cle_interop: '96001_AbCd_00012',
      ban_enrich_legacy_deprecated_id_address: '96001_AbCd_00012',
    }
    const input = { ...source(), rows: [row, { ...row, __balRowIndex: 1, id_ban_adresse: uuid }] }
    const result = prepareEnrichmentRequest(input)
    expect(result.rows).toEqual(
      input.rows.map((item) => ({
        ...item,
        id_ban_commune: uuid,
        id_ban_toponyme: uuid,
        id_ban_adresse: uuid,
      })),
    )
    expect(row.id_ban_commune).toBe(uuid.toUpperCase())
    expect(result.rows[0].cle_interop).toBe('96001_AbCd_00012')
    expect(result.rows[0].ban_enrich_legacy_deprecated_id_address).toBe('96001_AbCd_00012')
    expect(result.meta.enrichmentSourceHash).toBe(
      prepareEnrichmentRequest({ ...input, rows: result.rows }).meta.enrichmentSourceHash,
    )
    expect(
      prepareEnrichmentRequest({
        ...source(),
        rows: [{ ...row, id_ban_commune: 'LEGACY-NON-UUID' }],
      }).rows[0].id_ban_commune,
    ).toBe('LEGACY-NON-UUID')
  })
  it('refuses duplicate source indexes before fanout', () => {
    const input = source()
    input.rows.push(input.rows[0])
    expect(() => prepareEnrichmentRequest(input)).toThrow()
  })
})
