import { describe, expect, it, vi } from 'vitest'

import type { BalRow } from '@ban/rabbitmq'

import { administrativeFixture } from './administrative-context.fixture.js'
import { getBanObjectsFromBalRows } from './helper.js'

const row = {
  id_ban_commune: 'district',
  id_ban_toponyme: 'toponym',
  id_ban_adresse: 'address',
  commune_nom: 'Commune fictive',
  voie_nom: 'Voie fictive',
  numero: '0',
  long: '2.5',
  lat: '48.5',
}

describe('BAL object construction', () => {
  it('keeps identifiers, translated labels and accumulated raw coordinates', () => {
    const result = getBanObjectsFromBalRows(
      [row, { ...row, voie_nom_bre: 'Hent', long: '3' }],
      'fra',
    )
    expect(Object.keys(result.districts)).toEqual(['district'])
    expect(Object.keys(result.commonToponyms)).toEqual(['toponym'])
    expect(Object.keys(result.addresses)).toEqual(['address'])
    expect(result.commonToponyms.toponym.labels).toEqual([
      { isoCode: 'fra', value: 'Voie fictive' },
      { isoCode: 'bre', value: 'Hent' },
    ])
    expect(result.addresses.address.positions).toEqual([
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: ['2.5', '48.5'] }),
      }),
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: ['3', '48.5'] }),
      }),
    ])
    expect(result.addresses.address.number).toBe('0')
    expect(result.addresses.address.certified).toBe(false)
  })

  it('rejects a translated label with a non-string value', () => {
    expect(() => getBanObjectsFromBalRows([{ ...row, voie_nom_bre: {} }], 'fra')).toThrow(
      'Expected a BAL label string',
    )
  })

  it.each([undefined, 'unused-address'])(
    'keeps a toponym without creating an address for address ID %s',
    (id_ban_adresse) => {
      const result = getBanObjectsFromBalRows([{ ...row, numero: '99999', id_ban_adresse }], 'fra')
      expect(Object.keys(result.districts)).toEqual(['district'])
      expect(Object.keys(result.commonToponyms)).toEqual(['toponym'])
      expect(result.addresses).toEqual({})
    },
  )

  it('keeps identifiers and all address positions alongside a toponym without address', () => {
    const result = getBanObjectsFromBalRows(
      [
        row,
        { ...row, long: '3' },
        {
          ...row,
          id_ban_toponyme: 'empty-toponym',
          id_ban_adresse: undefined,
          voie_nom: 'Lieu fictif',
          numero: '99999',
        },
      ],
      'fra',
    )
    expect(Object.keys(result.districts)).toEqual(['district'])
    expect(Object.keys(result.commonToponyms)).toEqual(['toponym', 'empty-toponym'])
    expect(Object.keys(result.addresses)).toEqual(['address'])
    expect(result.addresses.address.positions).toEqual([
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: ['2.5', '48.5'] }),
      }),
      expect.objectContaining({
        geometry: expect.objectContaining({ coordinates: ['3', '48.5'] }),
      }),
    ])
  })

  it('preserves fallback identifiers and the toponym-only sentinel', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const fallback = getBanObjectsFromBalRows([{ ...row, commune_insee: '96001' }], 'fra', false)
      expect(Object.keys(fallback.addresses)).toEqual(['no-id-address--96001--VOIE_FICTIVE--0'])
      const toponymOnly = getBanObjectsFromBalRows(
        [{ ...row, commune_insee: '96001', numero: '99999' }],
        'fra',
        false,
      )
      expect(Object.keys(toponymOnly.addresses)).toEqual([])
      expect(Object.keys(toponymOnly.commonToponyms)).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })
  it('groups both COG spellings in one fallback and keeps the original rows', () => {
    const padded = { ...row, commune_insee: ' \t96001\u00a0' }
    const objects = getBanObjectsFromBalRows(
      [padded, { ...row, commune_insee: '96001', long: '3' }],
      'fra',
      false,
    )
    expect(Object.keys(objects.districts)).toEqual(['no-id-district--96001'])
    expect(Object.keys(objects.commonToponyms)).toEqual(['no-id-toponym--96001--VOIE_FICTIVE'])
    expect(Object.keys(objects.addresses)).toEqual(['no-id-address--96001--VOIE_FICTIVE--0'])
    const [address] = Object.values(objects.addresses)
    expect(address.positions).toHaveLength(2)
    expect(address.meta.insee).toMatchObject({ cog: '96001' })
    expect(padded.commune_insee).toBe(' \t96001\u00a0')
  })
  it.each([
    { numero: '0', addresses: 1 },
    { numero: '12', addresses: 1 },
    { numero: '99999', addresses: 0 },
    { numero: '0x1869F', addresses: 0 },
    { numero: ' \t+0X1869f', addresses: 0 },
    { numero: '099999', addresses: 0 },
    { numero: '99999suffix', addresses: 0 },
    { numero: '0b11', addresses: 1 },
  ])('preserves fallback address classification for $numero', ({ numero, addresses }) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const result = getBanObjectsFromBalRows(
        [{ ...row, commune_insee: '96001', numero }],
        'fra',
        false,
      )
      expect(Object.keys(result.addresses)).toHaveLength(addresses)
    } finally {
      log.mockRestore()
    }
  })
})

const administrativeRow = {
  id_ban_commune: administrativeFixture.districtId,
  commune_insee: '96001',
  commune_nom: 'COMMUNE FICTIVE',
  id_ban_toponyme: '11111111-1111-4111-8111-111111111102',
  voie_nom: 'VOIE FICTIVE',
  id_ban_adresse: '11111111-1111-4111-8111-111111111103',
  numero: '1',
  long: 1,
  lat: 45,
  x: 1,
  y: 1,
  ban_enrich_administrative_context: administrativeFixture,
}

describe('BAL writer administrative mapping', () => {
  it('preserves context when a missing address identifier requires a Mongo-only deposit', () => {
    const row = { ...administrativeRow, id_ban_adresse: undefined }
    const result = getBanObjectsFromBalRows([row], 'fra', false)
    expect(result.districts['no-id-district--96001'].administrativeContext).toEqual(
      administrativeFixture,
    )
  })

  it('preserves the complete administrative context in the Mongo district document', () => {
    const result = getBanObjectsFromBalRows([administrativeRow], 'fra')
    expect(result.districts[administrativeRow.id_ban_commune].administrativeContext).toEqual(
      administrativeFixture,
    )
    expect(result.addresses[administrativeRow.id_ban_adresse].districts).toEqual(
      expect.objectContaining({ administrativeContext: administrativeFixture }),
    )
  })
  it('refuses context assigned to another district instead of silently publishing it', () => {
    expect(() =>
      getBanObjectsFromBalRows(
        [
          {
            ...administrativeRow,
            ban_enrich_administrative_context: {
              ...administrativeFixture,
              districtId: administrativeRow.id_ban_adresse,
            },
          },
        ],
        'fra',
      ),
    ).toThrow('another district')
  })
})

it('groups case-equivalent UUIDs and keeps every position and parent reference', () => {
  const ids = {
    id_ban_commune: '00000000-ABCD-4000-8000-000000000001',
    id_ban_toponyme: '00000000-ABCD-4000-8000-000000000002',
    id_ban_adresse: '00000000-ABCD-4000-8000-000000000003',
  }
  const first = { ...row, ...ids, id_ban_toponymes_secondaires: ids.id_ban_toponyme }
  const second = {
    ...first,
    ...Object.fromEntries(Object.entries(ids).map(([key, value]) => [key, value.toLowerCase()])),
    long: '3',
  }
  const objects = getBanObjectsFromBalRows([first, second], 'fra')
  expect(Object.keys(objects.districts)).toEqual([ids.id_ban_commune.toLowerCase()])
  expect(Object.keys(objects.commonToponyms)).toEqual([ids.id_ban_toponyme.toLowerCase()])
  expect(Object.keys(objects.addresses)).toEqual([ids.id_ban_adresse.toLowerCase()])
  const address = Object.values(objects.addresses)[0]
  expect(address.positions).toHaveLength(2)
  expect(address.districtID).toBe(ids.id_ban_commune.toLowerCase())
  expect(address.secondaryCommonToponymIDs).toEqual([ids.id_ban_toponyme.toLowerCase()])
  expect(first.id_ban_commune).toBe(ids.id_ban_commune)
})

const postalRow = {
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
const select = (rows: BalRow[] = [postalRow]) => {
  const objects = getBanObjectsFromBalRows(rows, 'fra')
  return {
    address: objects.addresses[postalRow.id_ban_adresse],
    toponym: objects.commonToponyms[postalRow.id_ban_toponyme],
  }
}

describe('writer postal mapping', () => {
  it('keeps the previous projection for replay and ignores source CSV cells pretending to be contributions', () => {
    const input = { ...postalRow, ban_enrich_postal: undefined }
    for (const object of Object.values(select([input]))) {
      expect(object.meta.laPoste).toEqual({ codePostal: [] })
    }
    const csv = { ...input, ban_enrich_postal: 'source', ban_enrich_code_postal: '96001|96002' }
    for (const object of Object.values(select([csv]))) {
      expect(object.meta.laPoste).toEqual({ codePostal: [['96001', '96002']] })
    }
    expect(() => select([postalRow, csv])).toThrow('Invalid postal enrichment')
  })

  it('uses the final toponym aggregate even for the first of two distinct addresses', () => {
    const other = {
      ...postalRow,
      __balRowIndex: 1,
      numero: '13',
      id_ban_adresse: '00000000-0000-4000-8000-000000096004',
      ban_enrich_postal: { status: 'matched', codes: ['96002'], labels: { '96002': 'SECTEUR' } },
    }
    for (const rows of [
      [postalRow, other],
      [other, postalRow],
    ]) {
      const { address, toponym } = select(rows)
      expect(address.mainCommonToponym).toMatchObject({ meta: { laPoste: toponym.meta.laPoste } })
      expect(address.meta.laPoste?.codePostal).toEqual(['96001'])
    }
  })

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
      ...postalRow,
      __balRowIndex: 1,
      lat: 47,
      ban_enrich_postal: {
        status: 'matched',
        codes: ['96002'],
        labels: { '96002': 'SECTEUR FICTIF' },
      },
    }
    const input = [postalRow, second, second]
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
      const input = { ...postalRow, ban_enrich_postal: { status, codes: [], labels: {} } }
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
      postalRow,
      { ...postalRow, ban_enrich_postal: { status: 'ambiguous', codes: [], labels: {} } },
    ])
    expect(result.address.meta.laPoste?.statuses).toEqual(['ambiguous', 'matched'])
  })

  it('refuses inconsistent paired labels rather than silently selecting the last row', () => {
    expect(() =>
      select([
        postalRow,
        {
          ...postalRow,
          ban_enrich_postal: {
            ...postalRow.ban_enrich_postal,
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
    { status: ['ambiguous'], codes: [], labels: {} },
    { status: 'matched', codes: ['96001', '96001'], labels: { '96001': 'FICTIVE' } },
    { status: 'matched', codes: ['96001'], labels: {} },
    { status: 'matched', codes: [], labels: {} },
    { status: 'ambiguous', codes: ['96001'], labels: { '96001': 'FICTIVE' } },
    { status: 'not-found', codes: [], labels: { '96001': 'FICTIVE' } },
    { status: 'matched', codes: ['96001'], labels: { '96001': ' ' } },
  ])('refuses malformed enrichment %#', (postal) => {
    expect(() =>
      getBanObjectsFromBalRows([{ ...postalRow, ban_enrich_postal: postal }], 'fra'),
    ).toThrow('Invalid postal enrichment')
  })
})

const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const targetRow = (extra = {}) => ({
  id_ban_commune: ids[0],
  id_ban_toponyme: ids[1],
  id_ban_adresse: ids[2],
  commune_insee: '96001',
  commune_nom: 'Commune fictive',
  voie_nom: 'Voie fictive',
  numero: '12',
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
        targetRow({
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
        targetRow({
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
        targetRow({ cle_interop: '96001_a001_00012' }),
        targetRow({ id_ban_adresse: ids[3], numero: '13', cle_interop: '96001_b002_00013' }),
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
    const objects = getBanObjectsFromBalRows([targetRow()], 'fra')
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
  const source = targetRow({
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
  expect(objects.addresses[ids[2]].meta.interop).toMatchObject({
    balProvidedKey: '96001_a001_00012',
  })
  expect(objects.addresses[ids[2]].meta.interopSelection).toMatchObject({
    retainedKey: '96001_a001_00012',
  })
})

it('groups mixed-case BAN UUID spellings as one object while retaining both positions', () => {
  const source = targetRow({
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
