import { describe, expect, it } from 'vitest'

import { hash, ownsField, sourceHash, sourceRows } from './enrichment-contract.js'

describe('shared enrichment correlation contract', () => {
  it('retains raw identity and ID-Fix provenance while ignoring only owned overlays', () => {
    const row = {
      __balRowIndex: 0,
      id_ban_adresse: '00000000-0000-4000-8000-000000000001',
      ban_enrich_hash_id_fix: 'synthetic-source-hash',
    }
    expect(
      sourceRows([{ ...row, ban_enrich_postal: { status: 'not-found', codes: [], labels: {} } }]),
    ).toEqual([row])
    expect(sourceHash('fixture', [row])).not.toBe(
      sourceHash('fixture', [{ ...row, ban_enrich_hash_id_fix: 'different' }]),
    )
    expect(sourceHash('fixture', [row])).not.toBe(
      sourceHash('fixture', [{ ...row, __balRowIndex: 1 }]),
    )
  })
  it('keeps canonical fingerprints independent of object key order', () => {
    expect(hash({ a: 1, b: [2, 3] })).toBe(hash({ b: [2, 3], a: 1 }))
    expect(hash({ a: 1, b: [2, 3] })).not.toBe(hash({ a: 1, b: [3, 2] }))
  })
  it('separates field ownership so stale source rows cannot overwrite another enrichment', () => {
    expect(ownsField('postal-code', 'ban_enrich_administrative_context')).toBe(false)
    expect(ownsField('target-key', 'ban_enrich_legacy_deprecated_id_address')).toBe(true)
    expect(ownsField('ban-district-admin', 'ban_enrich_administrative_context')).toBe(true)
    expect(ownsField('old-district', 'ban_enrich_hash_id_fix')).toBe(false)
  })
})
