import { describe, expect, it } from 'vitest'

import { getBanObjectsFromBalRows } from './helper.js'
import { projectMongoObjects } from './mongoDocuments.js'

const row = {
  commune_insee: '96001',
  voie_nom: 'Fictive',
  numero: '0',
  id_ban_commune: 'source-district',
  id_ban_toponyme: 'source-toponym',
  id_ban_adresse: 'source-address',
  ban_enrich_ban_target_keys_address: ['source-address'],
  id_ban_toponymes_secondaires: 'source-secondary',
}

describe('publication projections', () => {
  it('strips every nested Ban-ID reference and target key in fallback without changing the source', () => {
    const objects = getBanObjectsFromBalRows([row], 'fra', false)
    const result = projectMongoObjects(objects, false, '2026-01-01T00:00:00.000Z')
    const payloads = Object.values(result).flatMap((entries) => entries.map(([, value]) => value))
    expect(JSON.stringify(payloads)).not.toMatch(
      /source-district|source-toponym|source-address|source-secondary|no-id-/,
    )
    expect(result.addresses[0][1].number).toBe('0')
    expect(result.addresses[0][1].lastRecordDate).toBe('2026-01-01T00:00:00.000Z')
    expect(Object.keys(objects.addresses)[0]).toContain('no-id-')
  })
  it('makes replay deterministic across reconstruction times, preserving business dates', () => {
    const first = getBanObjectsFromBalRows([{ ...row, date_der_maj: '2025-01-01' }], 'fra')
    const next = structuredClone(first)
    next.districts[row.id_ban_commune].lastRecordDate = 'different technical date'
    expect(projectMongoObjects(first, true, 'fixed')).toEqual(
      projectMongoObjects(next, true, 'fixed'),
    )
    expect(projectMongoObjects(first, true, 'fixed').addresses[0][1]).toMatchObject({
      id: 'source-address',
      legalityDate: '2025-01-01',
      storedAt: 'fixed',
    })
  })
})
