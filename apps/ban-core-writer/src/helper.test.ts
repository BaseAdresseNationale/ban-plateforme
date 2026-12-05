import { describe, expect, it, vi } from 'vitest'

vi.mock('@ban/tools', () => ({ getUUIDv4: () => '00000000-0000-4000-8000-000000000099' }))

import { administrativeFixture } from './administrative-context.fixture.js'
import { getBanObjectsFromBalRows } from './helper.js'

const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const row = (extra = {}) => ({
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
  x: 0,
  y: 0,
  ...extra,
})

describe('writer target-key metadata preservation', () => {
  it('preserves source/calculated/retained meanings through actual persistence schemas', () => {
    const objects = getBanObjectsFromBalRows(
      [
        row({
          cle_interop: '96002_a001_00012',
          ban_enrich_deprecated_cle_interop: '96001_abc123_00012',
          ban_enrich_retained_cle_interop: '96002_a001_00012',
          ban_enrich_ban_target_keys_address: ['96001~VOIE-FICTIVE~12'],
          ban_enrich_ban_target_keys_toponym: ['96001~VOIE-FICTIVE'],
          ban_enrich_ban_target_keys_district: ['96001'],
        }),
      ],
      'fra',
    )
    const address = objects.addresses[ids[2]]
    expect(address.meta.interop).toEqual({
      balProvidedKey: '96002_a001_00012',
      banComputedKey: '96001_abc123_00012',
    })
    expect(address.meta.interopSelection).toEqual({ retainedKey: '96002_a001_00012' })
    expect(address.meta.ban?.targetKeys).toEqual(['96001~VOIE-FICTIVE~12'])
    expect(objects.commonToponyms[ids[1]].meta.ban?.targetKeys).toEqual(['96001~VOIE-FICTIVE'])
    expect(objects.districts[ids[0]].meta.ban?.targetKeys).toEqual(['96001'])
  })

  it('does not manufacture a computed key for a permanent supplied key', () => {
    const objects = getBanObjectsFromBalRows(
      [
        row({
          cle_interop: '96002_a001_00012',
          ban_enrich_retained_cle_interop: '96002_a001_00012',
        }),
      ],
      'fra',
    )
    const address = objects.addresses[ids[2]]
    expect(address.meta.interop).toEqual({ balProvidedKey: '96002_a001_00012' })
    expect(address.meta.interop).not.toHaveProperty('banComputedKey')
  })

  it('does not attribute the last address interop key to its district or toponym', () => {
    const objects = getBanObjectsFromBalRows(
      [
        row({ cle_interop: '96001_a001_00012' }),
        row({ id_ban_adresse: ids[3], numero: 13, cle_interop: '96001_b002_00013' }),
      ],
      'fra',
    )
    for (const parent of [objects.districts[ids[0]], objects.commonToponyms[ids[1]]]) {
      expect(parent.meta).not.toHaveProperty('interop')
      expect(parent.meta.ban).not.toHaveProperty('DEPRECATED_cleInterop')
      expect(parent.meta.ban).not.toHaveProperty('DEPRECATED_cleInteropBAN')
    }
    expect(objects.commonToponyms[ids[1]].meta.ban).not.toHaveProperty('DEPRECATED_id')
  })

  it('accepts previous callers without enrichment and omits invented empty target keys', () => {
    const objects = getBanObjectsFromBalRows([row()], 'fra')
    for (const object of [
      objects.districts[ids[0]],
      objects.commonToponyms[ids[1]],
      objects.addresses[ids[2]],
    ])
      expect(object.meta.ban).not.toHaveProperty('targetKeys')
    expect(objects.addresses[ids[2]].meta).not.toHaveProperty('interop')
  })
})

it('stores explicit deprecated legacy identifiers separately for every object and keeps positions', () => {
  const source = row({
    ban_enrich_legacy_deprecated_id_district: '96001',
    ban_enrich_legacy_deprecated_id_toponym: '96001_a001',
    ban_enrich_legacy_deprecated_id_address: '96001_abc123_00012',
    cle_interop: '96001_a001_00012',
    ban_enrich_retained_cle_interop: '96001_a001_00012',
  })
  const objects = getBanObjectsFromBalRows([source, { ...source, long: 1 }], 'fra')
  expect(objects.addresses[ids[2]].meta.ban.legacyDeprecatedId).toBe('96001_abc123_00012')
  expect(objects.commonToponyms[ids[1]].meta.ban.legacyDeprecatedId).toBe('96001_a001')
  expect(objects.districts[ids[0]].meta.ban.legacyDeprecatedId).toBe('96001')
  expect(objects.addresses[ids[2]].positions).toHaveLength(2)
  expect(objects.addresses[ids[2]].meta.interop.balProvidedKey).toBe('96001_a001_00012')
  expect(objects.addresses[ids[2]].meta.interopSelection.retainedKey).toBe('96001_a001_00012')
})

describe('postal enrichment contract', () => {
  const row = {
    __balRowIndex: 0,
    commune_insee: '96001',
    commune_nom: 'Commune fictive',
    id_ban_commune: '00000000-0000-4000-8000-000000096001',
    id_ban_toponyme: '00000000-0000-4000-8000-000000096002',
    id_ban_adresse: '00000000-0000-4000-8000-000000096003',
    voie_nom: 'Voie fictive',
    numero: '12',
    long: 2,
    lat: 46,
    ban_enrich_postal: {
      status: 'matched',
      codes: ['96001'],
      labels: { '96001': 'COMMUNE FICTIVE' },
    },
  }
  const select = (rows: Record<string, unknown>[] = [row]) => {
    const objects = getBanObjectsFromBalRows(rows, 'fra')
    return {
      address: objects.addresses[row.id_ban_adresse],
      toponym: objects.commonToponyms[row.id_ban_toponyme],
    }
  }

  describe('writer postal mapping', () => {
    it('passes flat postal codes and paired delivery labels to both read objects', () => {
      for (const object of Object.values(select())) {
        expect(object.meta.laPoste).toEqual({
          codePostal: ['96001'],
          libelleAcheminement: 'COMMUNE FICTIVE',
          libellesAcheminement: { '96001': 'COMMUNE FICTIVE' },
          statuses: ['matched'],
        })
      }
    })

    it('unions postal results from position rows without dropping a position or nesting arrays', () => {
      const second = {
        ...row,
        __balRowIndex: 1,
        lat: 47,
        ban_enrich_postal: {
          status: 'matched',
          codes: ['96002'],
          labels: { '96002': 'SECTEUR FICTIF' },
        },
      }
      const input = [row, second, second]
      const result = select(input)
      expect(result.address.positions).toHaveLength(3)
      for (const object of Object.values(result)) {
        expect(object.meta.laPoste).toEqual({
          codePostal: ['96001', '96002'],
          libelleAcheminement: null,
          libellesAcheminement: { '96001': 'COMMUNE FICTIVE', '96002': 'SECTEUR FICTIF' },
          statuses: ['matched'],
        })
      }
      expect(select(input).address.meta.laPoste).toEqual(result.address.meta.laPoste)
    })

    it.each(['not-found', 'ambiguous'])(
      'keeps the explicit %s result without fabricating a code',
      (status) => {
        const input = { ...row, ban_enrich_postal: { status, codes: [], labels: {} } }
        for (const object of Object.values(select([input]))) {
          expect(object.meta.laPoste).toEqual({
            codePostal: [],
            libelleAcheminement: null,
            libellesAcheminement: {},
            statuses: [status],
          })
        }
      },
    )

    it('keeps an uncertain result beside a matched position', () => {
      const result = select([
        row,
        { ...row, ban_enrich_postal: { status: 'ambiguous', codes: [], labels: {} } },
      ])
      expect(result.address.meta.laPoste.statuses).toEqual(['ambiguous', 'matched'])
    })

    it('refuses inconsistent paired labels rather than silently selecting the last row', () => {
      expect(() =>
        select([
          row,
          {
            ...row,
            ban_enrich_postal: {
              ...row.ban_enrich_postal,
              labels: { '96001': 'CONFLICTING LABEL' },
            },
          },
        ]),
      ).toThrow('Inconsistent postal delivery labels')
    })

    it.each([
      null,
      {},
      { status: 'matched', codes: [['96001']], labels: {} },
      { status: 'matched', codes: ['96001'], labels: {} },
      { status: 'matched', codes: [], labels: {} },
      { status: 'ambiguous', codes: ['96001'], labels: { '96001': 'FICTIVE' } },
      { status: 'not-found', codes: [], labels: { '96001': 'FICTIVE' } },
      { status: 'matched', codes: ['96001'], labels: { '96001': ' ' } },
    ])('refuses malformed enrichment %#', (postal) => {
      expect(() =>
        getBanObjectsFromBalRows([{ ...row, ban_enrich_postal: postal }], 'fra'),
      ).toThrow('Invalid postal enrichment')
    })
  })
})

describe('administrative enrichment contract', () => {
  const row = {
    id_ban_commune: administrativeFixture.districtId,
    commune_insee: '96001',
    commune_nom: 'COMMUNE FICTIVE',
    id_ban_toponyme: '11111111-1111-4111-8111-111111111102',
    voie_nom: 'VOIE FICTIVE',
    id_ban_adresse: '11111111-1111-4111-8111-111111111103',
    numero: 1,
    long: 1,
    lat: 45,
    x: 1,
    y: 1,
    ban_enrich_administrative_context: administrativeFixture,
  }

  describe('BAL writer administrative mapping', () => {
    it('preserves the complete administrative context in the Mongo district document', () => {
      const result = getBanObjectsFromBalRows([row], 'fra')
      expect(result.districts[row.id_ban_commune].administrativeContext).toEqual(
        administrativeFixture,
      )
      expect(result.addresses[row.id_ban_adresse].districts.administrativeContext).toEqual(
        administrativeFixture,
      )
    })
    it('refuses context assigned to another district instead of silently publishing it', () => {
      expect(() =>
        getBanObjectsFromBalRows(
          [
            {
              ...row,
              ban_enrich_administrative_context: {
                ...administrativeFixture,
                districtId: row.id_ban_adresse,
              },
            },
          ],
          'fra',
        ),
      ).toThrow('another district')
    })
  })
})

it('groups mixed-case BAN UUID spellings as one object while retaining both positions', () => {
  const source = row({
    id_ban_commune: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    id_ban_toponyme: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    id_ban_adresse: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  })
  const objects = getBanObjectsFromBalRows(
    [
      source,
      {
        ...source,
        long: 1,
        id_ban_commune: source.id_ban_commune.toUpperCase(),
        id_ban_toponyme: source.id_ban_toponyme.toUpperCase(),
        id_ban_adresse: source.id_ban_adresse.toUpperCase(),
      },
    ],
    'fra',
  )
  expect(Object.keys(objects.districts)).toEqual([source.id_ban_commune])
  expect(Object.keys(objects.commonToponyms)).toEqual([source.id_ban_toponyme])
  expect(Object.keys(objects.addresses)).toEqual([source.id_ban_adresse])
  expect(objects.addresses[source.id_ban_adresse].positions).toHaveLength(2)
})

it('compares administrative district UUIDs by canonical value without mutating provenance', () => {
  const districtId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const context = { ...administrativeFixture, districtId: districtId.toUpperCase() }
  const source = {
    ...row({ id_ban_commune: districtId }),
    ban_enrich_administrative_context: context,
  }
  const objects = getBanObjectsFromBalRows([source], 'fra')
  expect(objects.districts[districtId].administrativeContext).toEqual(context)
  expect(source.ban_enrich_administrative_context.districtId).toBe(districtId.toUpperCase())
})
