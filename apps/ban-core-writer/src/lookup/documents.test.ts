import { describe, expect, it } from 'vitest'

import { InvalidLookupInput } from './contracts.js'
import { prepareLookupDocuments } from './documents.js'
import { fixtureAdmin, fixtureBal, fixtureIds, fixtureRow } from './test-support/fixture.js'

const now = new Date('2026-01-04T00:00:00.000Z')
const prepared = (rows = [fixtureRow()]) =>
  prepareLookupDocuments(fixtureBal(rows), fixtureAdmin, now)
describe('prepared V1 lookup documents', () => {
  it('prepares complete commune, voie and adresse payloads using real writer identity grouping', () => {
    const docs = prepared()
    expect(docs.map((doc) => doc.kind)).toEqual(['address', 'toponym', 'district'])
    expect(docs[0].payload).toMatchObject({
      type: 'numero',
      id: '96001_a001_00012',
      banId: fixtureIds[2],
      numero: 12,
      dateMAJ: '2026-01-02',
      codePostal: '96001',
      libelleAcheminement: 'FICTIF',
      voie: { id: '96001_a001', nomVoie: 'Voie fictive' },
      commune: { id: '96001', nom: 'Commune fictive' },
      x: 700000,
      y: 6600000,
      certifie: true,
      withBanId: true,
    })
    expect(docs[0].payload).not.toHaveProperty('codeCommune')
    expect(docs[0].payload).not.toHaveProperty('idVoie')
    expect(docs[0].payload.adressesOriginales).toHaveLength(1)
    expect(docs[1].payload).toMatchObject({
      type: 'voie',
      id: '96001_a001',
      nbNumeros: 1,
      nbNumerosCertifies: 1,
      commune: { banId: fixtureIds[0] },
      numeros: [{ id: '96001_a001_00012' }],
    })
    expect(docs[2].payload).toMatchObject({
      type: 'commune',
      id: '96001',
      nbNumeros: 1,
      nbNumerosCertifies: 1,
      nbVoies: 1,
      nbLieuxDits: 0,
      population: 42,
      composedAt: now.toISOString(),
      idRevision: 'synthetic-revision',
    })
  })
  it('counts objects rather than lines, retains first position, all positions and historical replacement of parcel metadata', () => {
    const docs = prepared([
      fixtureRow({ cad_parcelles: 'synthetic-A|synthetic-B' }),
      fixtureRow({
        __balRowIndex: 1,
        long: 3.1,
        cad_parcelles: 'synthetic-B|synthetic-C',
        date_der_maj: '2026-01-03',
      }),
    ])
    expect(docs[0].payload.positions).toHaveLength(2)
    expect(docs[0].payload.position).toEqual({ type: 'Point', coordinates: [3, 46.5] })
    expect(docs[0].payload.parcelles).toEqual(['synthetic-B', 'synthetic-C'])
    expect(docs[0].payload.dateMAJ).toBe('2026-01-03')
    expect(docs[2].payload.nbNumeros).toBe(1)
    expect(docs[2].payload.nbNumerosCertifies).toBe(1)
  })
  it('uses unique addresses for the historical centroid and sorts nested numeros by interop', () => {
    const docs = prepared([
      fixtureRow(),
      fixtureRow({ __balRowIndex: 1, long: 3.2 }),
      fixtureRow({
        __balRowIndex: 2,
        id_ban_adresse: fixtureIds[3],
        numero: 2,
        long: 4,
        ban_enrich_legacy_deprecated_id_address: '96001_a001_00002',
        ban_enrich_retained_cle_interop: '96001_a001_00002',
      }),
    ])
    expect(docs.find((doc) => doc.kind === 'toponym')?.payload.position).toEqual({
      type: 'Point',
      coordinates: [3.5, 46.5],
    })
    expect(
      (
        (docs.find((doc) => doc.kind === 'toponym')?.payload.numeros ?? []) as { numero: number }[]
      ).map((n) => n.numero),
    ).toEqual([2, 12])
  })
  it('supports zero coordinates and number zero without fabricating a legal projection', () => {
    const docs = prepared([fixtureRow({ numero: 0, long: 0, lat: 0 })])
    expect(docs[0].payload).toMatchObject({ numero: 0, lon: 0, lat: 0 })
    expect(docs[0].payload).not.toHaveProperty('x')
    expect(docs[0].payload.position).toEqual({ type: 'Point', coordinates: [0, 0] })
  })
  it('uses only published geometry for districts without numbered addresses', () => {
    const isolated = fixtureRow({ numero: 99999, id_ban_adresse: undefined })
    const geometry = (rows: Record<string, unknown>[], withdrawn = new Set<string>()) =>
      prepareLookupDocuments(fixtureBal(rows), fixtureAdmin, now, withdrawn).find(
        (doc) => doc.kind === 'district',
      )?.payload.displayBBox
    expect(geometry([isolated])).toEqual([3, 46.5, 3, 46.5])
    expect(geometry([{ ...isolated, long: undefined, lat: undefined }])).toBeUndefined()
    expect(geometry([isolated], new Set([`toponym:${fixtureIds[1]}`]))).toBeUndefined()
    const other = fixtureRow({
      __balRowIndex: 1,
      numero: 99999,
      id_ban_adresse: undefined,
      id_ban_toponyme: fixtureIds[4],
      long: 3.2,
      lat: 46.7,
      ban_enrich_legacy_deprecated_id_toponym: '96001_b002',
    })
    expect(geometry([fixtureRow(), other])).toEqual([3, 46.5, 3.2, 46.7])
    expect(geometry([fixtureRow(), other], new Set([`toponym:${fixtureIds[4]}`]))).toEqual([
      3, 46.5, 3, 46.5,
    ])
  })
  it('prepares lieu-dit lookup with historical label-based selection of complementary addresses', () => {
    const docs = prepared([
      fixtureRow({ lieudit_complement_nom: 'Lieu fictif' }),
      fixtureRow({
        __balRowIndex: 1,
        id_ban_toponyme: fixtureIds[4],
        id_ban_adresse: undefined,
        voie_nom: 'Lieu fictif',
        numero: 99999,
        ban_enrich_legacy_deprecated_id_toponym: '96001_b002',
        ban_enrich_legacy_deprecated_id_address: undefined,
      }),
    ])
    const lieu = docs.find((doc) => doc.banId === fixtureIds[4])
    expect(lieu?.payload).toMatchObject({
      type: 'lieu-dit',
      id: '96001_b002',
      numeros: [{ idVoie: '96001_a001', banId: fixtureIds[2] }],
    })
    expect(docs.find((doc) => doc.kind === 'district')?.payload.nbLieuxDits).toBe(1)
    expect(docs.filter((doc) => doc.kind === 'address')).toHaveLength(1)
  })
  it('reuses ambiguous/absent postal results without inventing a code or technical success', () => {
    const rows = [fixtureRow({ ban_enrich_postal: { status: 'not-found', codes: [], labels: {} } })]
    expect(prepared(rows)[0].payload).not.toHaveProperty('codePostal')
    expect(
      prepared([
        fixtureRow({ ban_enrich_postal: { status: 'ambiguous', codes: [], labels: {} } }),
      ])[0].payload,
    ).not.toHaveProperty('codePostal')
    expect(
      prepared([
        fixtureRow({
          ban_enrich_postal: {
            status: 'matched',
            codes: ['96002', '96001'],
            labels: { '96001': 'FICTIF A', '96002': 'FICTIF B' },
          },
        }),
      ])[0].payload,
    ).toMatchObject({ codePostal: '96001|96002', libelleAcheminement: 'FICTIF A|FICTIF B' })
    expect(() => prepared([fixtureRow({ ban_enrich_postal: undefined })])).toThrow(
      InvalidLookupInput,
    )
  })
  it('uses beauty labels and preserved business dates rather than publication time', () => {
    const docs = prepared([
      fixtureRow({
        ban_enrich_beautified_labels_voie_nom: [
          { isoCode: 'fra', value: 'Voie embellie' },
          { isoCode: 'hyl', value: 'Voie fictive alternative' },
        ],
      }),
    ])
    expect((docs[0].payload.voie as Record<string, unknown>).nomVoie).toBe('Voie embellie')
    expect(docs[0].payload.dateMAJ).not.toBe(now.toISOString().slice(0, 10))
    expect(docs[1].payload).not.toHaveProperty('dateMAJ')
  })
  it('keeps canonical originals deterministic across preparation replays', () => {
    expect(prepared()).toEqual(prepared())
    expect(JSON.stringify(prepared())).toContain(now.toISOString())
  })
  it.each([
    { id_ban_adresse: undefined },
    { long: 'not-a-number' },
    { numero: -1 },
    { date_der_maj: '2026-02-31' },
    { ban_enrich_legacy_deprecated_id_address: undefined },
  ])('refuses incomplete/inconsistent preparation before publication (%j)', (extra) => {
    expect(() => prepared([fixtureRow(extra)])).toThrow(InvalidLookupInput)
  })
})

it('keeps the existing last-row scalar rule for certification and business dates', () => {
  const docs = prepared([
    fixtureRow({ certification_commune: '1', date_der_maj: '2026-01-03' }),
    fixtureRow({ __balRowIndex: 1, certification_commune: '0', date_der_maj: '2026-01-02' }),
  ])
  expect(docs[0].payload.certifie).toBe(false)
  expect(docs[0].payload.dateMAJ).toBe('2026-01-02')
})

it('refreshes current administrative values inside canonical originals as well as populated objects', () => {
  const updated = {
    ...fixtureAdmin,
    revision: 2,
    contentHash: 'b'.repeat(64),
    reference: { ...fixtureAdmin.reference, version: '0.0.1' },
    context: {
      ...fixtureAdmin.context,
      population: 84,
      name: 'Nom admin actualisé',
      type: 'commune nouvelle',
    },
  }
  const docs = prepareLookupDocuments(fixtureBal(), updated, now)
  expect(docs[0].payload.commune).toMatchObject({ nom: 'Nom admin actualisé' })
  const original = JSON.stringify(docs[0].payload.adressesOriginales)
  expect(original).toContain('Nom admin actualisé')
  expect(original).toContain('commune nouvelle')
  expect(original).toContain('0.0.1')
  expect(original).toContain('84')
  expect(original).not.toContain('"revision":1')
})

it('keeps all postal codes of the administrative commune without deriving a partial commune list from address codes', () => {
  const admin = {
    ...fixtureAdmin,
    context: { ...fixtureAdmin.context, postalCodes: ['96001', '96002'] },
  }
  const docs = prepareLookupDocuments(fixtureBal(), admin, now)
  expect(docs.find((doc) => doc.kind === 'district')?.payload.codesPostaux).toEqual([
    '96001',
    '96002',
  ])
  expect(prepared().find((doc) => doc.kind === 'district')?.payload.codesPostaux).toEqual([])
})

it('keeps the last explicit lieu-dit geometry and effective isLieuDit metadata', () => {
  const docs = prepared([
    fixtureRow(),
    fixtureRow({ __balRowIndex: 1, numero: 99999, id_ban_adresse: undefined, long: 3.1 }),
    fixtureRow({ __balRowIndex: 2, numero: 99999, id_ban_adresse: undefined, long: 3.2 }),
  ])
  expect(docs.find((doc) => doc.kind === 'toponym')?.payload).toMatchObject({
    type: 'lieu-dit',
    position: { type: 'Point', coordinates: [3.2, 46.5] },
  })
  expect(docs.find((doc) => doc.kind === 'district')?.payload).toMatchObject({
    nbLieuxDits: 1,
    nbVoies: 0,
  })
})
it('preserves a nonempty address complement and suffix when later cells are empty', () => {
  const docs = prepared([
    fixtureRow({ lieudit_complement_nom: 'HAMEAU FICTIF', suffixe: 'bis' }),
    fixtureRow({ __balRowIndex: 1, lieudit_complement_nom: '', suffixe: '' }),
  ])
  expect(docs[0].payload).toMatchObject({ lieuDitComplementNom: 'HAMEAU FICTIF', suffixe: 'bis' })
})
it('replaces whole parcel metadata only when a later row supplies source metadata', () => {
  expect(
    prepared([
      fixtureRow({ cad_parcelles: 'synthetic-A' }),
      fixtureRow({ __balRowIndex: 1, cad_parcelles: 'synthetic-B' }),
    ])[0].payload.parcelles,
  ).toEqual(['synthetic-B'])
  expect(
    prepared([
      fixtureRow({ cad_parcelles: 'synthetic-A' }),
      fixtureRow({ __balRowIndex: 1, cad_parcelles: '' }),
    ])[0].payload.parcelles,
  ).toEqual([])
  expect(
    prepared([
      fixtureRow({ cad_parcelles: 'synthetic-A', cle_interop: undefined }),
      fixtureRow({ __balRowIndex: 1, cad_parcelles: '', cle_interop: undefined }),
    ])[0].payload.parcelles,
  ).toEqual(['synthetic-A'])
})
it.each(['', 'unknown-position', 'constructor', 'toString', '__proto__'])(
  'uses historical autre fallback for position cell %s',
  (position) => {
    const address = prepared([fixtureRow({ position })])[0].payload
    expect(address.positionType).toBe('autre')
    expect(address.positions).toMatchObject([{ positionType: 'autre' }])
  },
)

describe('old-district prepared payload contract', () => {
  it.each([
    { ban_enrich_old_district_code: 42, ban_enrich_old_district_name: {} },
    ...['ban_enrich_old_district_code', 'ban_enrich_old_district_name'].flatMap((field) =>
      [42, 0, true, false, {}, []].map((value) => ({ [field]: value })),
    ),
  ])('rejects malformed old-district values in an injected ReadyBal (%j)', (extra) => {
    expect(() => prepared([fixtureRow(extra)])).toThrow(InvalidLookupInput)
  })
  it('preserves a complete nominal pair of old-district strings', () => {
    expect(
      prepared([
        fixtureRow({
          ban_enrich_old_district_code: '96000',
          ban_enrich_old_district_name: 'Ancienne commune fictive',
        }),
      ])[0].payload,
    ).toMatchObject({
      codeAncienneCommune: '96000',
      nomAncienneCommune: 'Ancienne commune fictive',
    })
  })
  it.each([
    {},
    { ban_enrich_old_district_code: undefined, ban_enrich_old_district_name: undefined },
    { ban_enrich_old_district_code: null, ban_enrich_old_district_name: null },
    { ban_enrich_old_district_code: '', ban_enrich_old_district_name: '' },
    { ban_enrich_old_district_code: '96000', ban_enrich_old_district_name: null },
    { ban_enrich_old_district_code: '', ban_enrich_old_district_name: 'Ancienne commune fictive' },
  ])('keeps absent, null, empty and incomplete string results absent from lookup (%j)', (extra) => {
    const payload = prepared([fixtureRow(extra)])[0].payload
    expect(payload).not.toHaveProperty('codeAncienneCommune')
    expect(payload).not.toHaveProperty('nomAncienneCommune')
  })
})
