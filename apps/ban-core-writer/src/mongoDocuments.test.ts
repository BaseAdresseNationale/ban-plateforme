import { describe, expect, it } from 'vitest'

import { administrativeFixture } from './administrative-context.fixture.js'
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
  it('removes the administrative Ban-ID from all fallback documents only', () => {
    const enriched = {
      ...row,
      id_ban_commune: administrativeFixture.districtId,
      ban_enrich_administrative_context: administrativeFixture,
    }
    const rows = [{ ...enriched, id_ban_adresse: undefined }]
    const fallback = projectMongoObjects(
      getBanObjectsFromBalRows(rows, 'fra', false),
      false,
      'fixed',
    )
    for (const entries of Object.values(fallback)) {
      expect(entries).toHaveLength(1)
      expect(JSON.stringify(entries[0][1])).not.toContain(administrativeFixture.districtId)
    }
    const { districtId, ...context } = administrativeFixture
    expect(fallback.districts[0][1].administrativeContext).toEqual(context)
    expect(fallback.addresses[0][1].districts.administrativeContext).toEqual(context)
    const full = projectMongoObjects(getBanObjectsFromBalRows([enriched], 'fra'), true, 'fixed')
    expect(full.districts[0][1].administrativeContext.districtId).toBe(districtId)
  })
  it.each([true, false])(
    'projects compact and repeated contexts identically, including nested parents (IDs: %s)',
    (withIds) => {
      const context = {
        ...administrativeFixture,
        districtId: 'abcdef00-0000-4000-8000-000000000001',
      }
      const first = {
        ...row,
        id_ban_commune: context.districtId.toUpperCase(),
        ban_enrich_administrative_context: context,
      }
      const next = {
        ...row,
        id_ban_commune: context.districtId,
        id_ban_toponyme: 'another-toponym',
        id_ban_adresse: 'another-address',
        voie_nom: 'Autre voie',
        numero: '2',
      }
      const repeated = [first, { ...next, ban_enrich_administrative_context: context }]
      const compact = projectMongoObjects(
        getBanObjectsFromBalRows([first, next], 'fra', withIds),
        withIds,
        'fixed',
      )
      expect(compact).toEqual(
        projectMongoObjects(getBanObjectsFromBalRows(repeated, 'fra', withIds), withIds, 'fixed'),
      )
      expect(compact.addresses).toHaveLength(2)
      const address = compact.addresses[1][1]
      expect(address.districts.administrativeContext.revision).toBe(context.revision)
      expect(address.mainCommonToponym.district.administrativeContext.revision).toBe(
        context.revision,
      )
      if (!withIds) expect(JSON.stringify(compact)).not.toContain(context.districtId)
    },
  )
  it('preserves alternating contexts in fallback when two districts share a code', () => {
    const a = administrativeFixture
    const b = { ...a, districtId: '11111111-1111-4111-8111-111111111102', revision: 2 }
    const repeated = [a, b, a].map((context, index) => ({
      ...row,
      numero: String(index),
      voie_nom: `Fictive ${index}`,
      id_ban_commune: context.districtId,
      id_ban_adresse: '',
      ban_enrich_administrative_context: context,
    }))
    const compact = [
      repeated[0],
      repeated[1],
      { ...repeated[2], ban_enrich_administrative_context: undefined },
    ]
    const project = (rows: typeof compact) =>
      projectMongoObjects(getBanObjectsFromBalRows(rows, 'fra', false), false, 'fixed')
    const result = project(compact)
    expect(result).toEqual(project(repeated))
    expect(
      result.addresses.map(([, address]) => address.districts.administrativeContext.revision),
    ).toEqual([1, 2, 1])
    expect(JSON.stringify(result)).not.toContain(a.districtId)
    expect(JSON.stringify(result)).not.toContain(b.districtId)
    const missing = project([
      repeated[0],
      { ...repeated[1], ban_enrich_administrative_context: undefined },
    ])
    expect(missing.addresses[1][1].districts).not.toHaveProperty('administrativeContext')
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

const legacyRow = {
  commune_insee: '96001',
  id_ban_commune: 'source-district',
  id_ban_toponyme: 'source-toponym',
  id_ban_adresse: 'source-address',
  id_ban_toponymes_secondaires: 'source-secondary',
  voie_nom: 'Voie fictive',
  numero: '0',
  cle_interop: 'legacy-key',
}

describe('published document compatibility', () => {
  it('preserves fallback assertions on documents and nested parents', () => {
    const objects = getBanObjectsFromBalRows([legacyRow], 'fra', false)
    const projection = projectMongoObjects(objects, false, 'fixed')
    for (const entries of Object.values(projection)) {
      const docs = entries.map(([, document]) => document)
      expect(JSON.stringify(docs)).not.toMatch(
        /no-id-|source-district|source-toponym|source-address|source-secondary/,
      )
      expect(docs[0]).not.toHaveProperty('id')
      expect(docs[0].meta.insee).not.toHaveProperty('mainId')
      expect(docs[0].meta.insee.cog).toBe('96001')
      expect(docs[0].meta.ban.DEPRECATED_cleInterop).toBe('legacy-key')
    }
    expect(objects.addresses[Object.keys(objects.addresses)[0]].id).toContain('no-id-')
    const address = projection.addresses[0][1]
    expect(address.districts).not.toHaveProperty('id')
    expect(address.mainCommonToponym).not.toHaveProperty('districtID')
    expect(address.number).toBe('0')
  })
  it.each(['', '99999'])(
    'keeps a topoynm-only projection without inventing addresses (%s)',
    (numero) => {
      const result = projectMongoObjects(
        getBanObjectsFromBalRows([{ ...legacyRow, id_ban_adresse: '', numero }], 'fra'),
        true,
        'fixed',
      )
      expect(result.addresses).toHaveLength(0)
      expect(result.commonToponyms[0][1].id).toBe('source-toponym')
    },
  )
  it('preserves the Ban-ID references of objects actually written with lifecycle', () => {
    const result = projectMongoObjects(getBanObjectsFromBalRows([legacyRow], 'fra'), true, 'fixed')
    const address = result.addresses[0][1]
    expect(address.id).toBe('source-address')
    expect(address.districtID).toBe('source-district')
    expect(address.mainCommonToponymID).toBe('source-toponym')
    expect(address.secondaryCommonToponymIDs).toEqual(['source-secondary'])
  })
})
