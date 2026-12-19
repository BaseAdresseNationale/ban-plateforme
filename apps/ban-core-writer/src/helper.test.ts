import { describe, expect, it, vi } from 'vitest'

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
