/** Cross-package contract: the real writer projection must survive persistence validation. */
import { expect, it } from 'vitest'

import parseBalForBan from '../../apps/bal-parser/src/parseBalForBan.js'
import { getBanObjectsFromBalRows } from '../../apps/ban-core-writer/src/helper.js'
import {
  contributionDigest,
  fuseContributions,
  parseContribution,
} from '../../apps/merger/src/contribution.js'
import { enrichMessage, prepareMessage } from '../../apps/target-key/src/keys.js'
import { banPgAddressSchema } from '../../packages/api/src/recovery/address.model.js'
import { banPgCommonToponymSchema } from '../../packages/api/src/recovery/commonToponym.model.js'
import { banPgDistrictSchema } from '../../packages/api/src/recovery/district.model.js'

it('preserves key metadata through the actual writer and persistence schemas', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const objects = getBanObjectsFromBalRows(
    [
      {
        id_ban_commune: id,
        id_ban_toponyme: id,
        id_ban_adresse: id,
        commune_insee: '96001',
        commune_nom: 'Commune fictive',
        voie_nom: 'Voie fictive',
        numero: 12,
        position: 'entrée',
        long: 0,
        lat: 0,
        cle_interop: '96002_a001_00012',
        ban_enrich_retained_cle_interop: '96002_a001_00012',
        ban_enrich_ban_target_keys_address: ['96001~VOIE-FICTIVE~12'],
        ban_enrich_ban_target_keys_toponym: ['96001~VOIE-FICTIVE'],
        ban_enrich_ban_target_keys_district: ['96001'],
      },
    ],
    'fra',
  )
  const address = banPgAddressSchema.parse(objects.addresses[id])
  expect(address.meta.interop).toEqual({ balProvidedKey: '96002_a001_00012' })
  expect(address.meta.interopSelection).toEqual({ retainedKey: '96002_a001_00012' })
  expect(address.meta.ban?.targetKeys).toEqual(['96001~VOIE-FICTIVE~12'])
  expect(banPgCommonToponymSchema.parse(objects.commonToponyms[id]).meta.ban?.targetKeys).toEqual([
    '96001~VOIE-FICTIVE',
  ])
  expect(banPgDistrictSchema.parse(objects.districts[id]).meta.ban?.targetKeys).toEqual(['96001'])
})

it.each(['voie_nom', 'toponyme'])(
  'keeps supplied and computed selections through the parser, merger and writer (%s)',
  async (roadField) => {
    const commune = '00000000-0000-4000-8000-000000000011'
    const toponym = '00000000-0000-4000-8000-000000000012'
    const supplied = '00000000-0000-4000-8000-000000000013'
    const computed = '00000000-0000-4000-8000-000000000014'
    const csv = [
      [
        'id_ban_commune',
        'id_ban_toponyme',
        'id_ban_adresse',
        'commune_insee',
        'commune_nom',
        roadField,
        'numero',
        'cle_interop',
        'position',
      ],
      [
        commune,
        toponym,
        supplied,
        '96001',
        'Commune fictive',
        'Rue fictive',
        '00',
        '96001_a001_00000',
        'entrée',
      ],
      [
        commune,
        toponym,
        supplied,
        '96001',
        'Commune fictive',
        'Rue fictive',
        '00',
        '96001_a001_00000',
        'bâtiment',
      ],
      [commune, toponym, computed, '96001', 'Commune fictive', 'Rue fictive', '12', '', 'entrée'],
      [
        commune,
        toponym,
        'identifiant-ignored',
        '96001',
        'Commune fictive',
        'Rue fictive',
        '99999',
        '96001_a001_99999',
        'entrée',
      ],
    ]
      .map((line, index) => [...line, ...(index === 0 ? ['long', 'lat'] : ['2', '48'])].join(';'))
      .join('\n')
    const message = { id: 'synthetic-target-key-contract', rows: await parseBalForBan(csv) }
    const input = prepareMessage(message)
    expect(input.roads).toHaveLength(1)
    const source = parseContribution(message)
    const target = parseContribution(enrichMessage(input, { [input.roads[0].key]: 'abc123' }))
    expect(contributionDigest(target, true)).toBe(contributionDigest(source, true))
    const result = fuseContributions({
      'target-key': target,
      beautifier: source,
      'old-district': source,
      'postal-code': source,
      'ban-district-admin': source,
    })
    const objects = getBanObjectsFromBalRows(result.rows, 'fra')
    expect(Object.keys(objects.addresses).sort()).toEqual([supplied, computed])
    expect(Object.keys(objects.commonToponyms)).toEqual([toponym])
    expect(objects.addresses[supplied].positions).toHaveLength(2)
    expect(objects.addresses[supplied].number).toBe('00')
    expect(banPgAddressSchema.parse(objects.addresses[supplied]).meta.interopSelection).toEqual({
      retainedKey: '96001_a001_00000',
    })
    expect(banPgAddressSchema.parse(objects.addresses[computed]).meta.interopSelection).toEqual({
      retainedKey: '96001_abc123_00012',
    })
    expect(banPgDistrictSchema.parse(objects.districts[commune]).meta.ban?.legacyDeprecatedId).toBe(
      '96001',
    )
    expect(
      banPgCommonToponymSchema.parse(objects.commonToponyms[toponym]).meta.ban?.legacyDeprecatedId,
    ).toBe('96001_a001')
    expect(banPgAddressSchema.parse(objects.addresses[supplied]).meta.ban?.legacyDeprecatedId).toBe(
      '96001_a001_00000',
    )
    expect(banPgAddressSchema.parse(objects.addresses[computed]).meta.ban?.legacyDeprecatedId).toBe(
      '96001_abc123_00012',
    )
  },
)

it('keeps target-key legacy IDs through writer grouping and actual persistence validators', () => {
  const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
  const row = {
    __balRowIndex: 0,
    id_ban_commune: ids[0],
    id_ban_toponyme: ids[1],
    id_ban_adresse: ids[2],
    commune_insee: '96001',
    commune_nom: 'Commune fictive',
    voie_nom: 'Voie fictive',
    numero: 12,
    position: 'entrée',
    long: 0,
    lat: 0,
    cle_interop: '96001_a001_00012',
  }
  const prepared = prepareMessage({
    id: 'legacy-writer-fixture',
    rows: [
      row,
      { ...row, __balRowIndex: 1, long: 1 },
      { ...row, __balRowIndex: 2, id_ban_adresse: ids[3] },
    ],
  })
  const enriched = enrichMessage(prepared, {})
  const objects = getBanObjectsFromBalRows(enriched.rows, 'fra')
  const first = banPgAddressSchema.parse(objects.addresses[ids[2]])
  const second = banPgAddressSchema.parse(objects.addresses[ids[3]])
  expect(first.positions).toHaveLength(2)
  expect(first.meta.ban?.legacyDeprecatedId).toBe('96001_a001_00012')
  expect(second.meta.ban?.legacyDeprecatedId).not.toBe(first.meta.ban?.legacyDeprecatedId)
  expect(second.meta.interop?.balProvidedKey).toBe('96001_a001_00012')
  expect(second.id).toBe(ids[3])
  expect(
    banPgCommonToponymSchema.parse(objects.commonToponyms[ids[1]]).meta.ban?.legacyDeprecatedId,
  ).toBe('96001_a001')
  expect(banPgDistrictSchema.parse(objects.districts[ids[0]]).meta.ban?.legacyDeprecatedId).toBe(
    '96001',
  )
})

it('preserves historical UUID equality from the real producer to writer persistence validation', () => {
  const ids = [
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  ]
  const source = {
    __balRowIndex: 0,
    id_ban_commune: ids[0],
    id_ban_toponyme: ids[1],
    id_ban_adresse: ids[2],
    commune_insee: '96001',
    commune_nom: 'Commune fictive',
    voie_nom: 'Voie fictive',
    numero: 12,
    position: 'entrée',
    long: 2,
    lat: 46,
    cle_interop: '96001_a001_00012',
  }
  const rows = [
    source,
    {
      ...source,
      __balRowIndex: 1,
      long: 2.01,
      id_ban_commune: ids[0].toUpperCase(),
      id_ban_toponyme: ids[1].toUpperCase(),
      id_ban_adresse: ids[2].toUpperCase(),
    },
    { ...source, __balRowIndex: 2, id_ban_adresse: ids[3].toUpperCase() },
  ]
  const original = structuredClone(rows)
  const enriched = enrichMessage(prepareMessage({ id: 'case-writer-fixture', rows }), {})
  const objects = getBanObjectsFromBalRows(enriched.rows, 'fra')
  expect(Object.keys(objects.districts)).toEqual([ids[0]])
  expect(Object.keys(objects.commonToponyms)).toEqual([ids[1]])
  expect(Object.keys(objects.addresses)).toEqual([ids[2], ids[3]])
  const same = banPgAddressSchema.parse(objects.addresses[ids[2]])
  const distinct = banPgAddressSchema.parse(objects.addresses[ids[3]])
  expect(same.positions).toHaveLength(2)
  expect(distinct.positions).toHaveLength(1)
  expect(same.meta.ban?.legacyDeprecatedId).toBe('96001_a001_00012')
  expect(distinct.meta.ban?.legacyDeprecatedId).not.toBe(same.meta.ban?.legacyDeprecatedId)
  expect(banPgCommonToponymSchema.parse(objects.commonToponyms[ids[1]]).id).toBe(ids[1])
  expect(banPgDistrictSchema.parse(objects.districts[ids[0]]).id).toBe(ids[0])
  for (const item of [same, distinct]) {
    expect(item.meta.interop?.balProvidedKey).toBe(source.cle_interop)
    expect(item.meta.interopSelection?.retainedKey).toBe(source.cle_interop)
    expect(item.meta.interop).not.toHaveProperty('banComputedKey')
  }
  expect(rows).toEqual(original)
  expect(enriched.rows[1].id_ban_adresse).toBe(ids[2].toUpperCase())
})
