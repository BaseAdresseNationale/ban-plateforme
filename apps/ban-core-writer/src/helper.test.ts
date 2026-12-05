import { describe, expect, it } from 'vitest'

import { getBanObjectsFromBalRows } from './helper.js'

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
          ban_enrich_postal: { ...row.ban_enrich_postal, labels: { '96001': 'CONFLICTING LABEL' } },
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
    expect(() => getBanObjectsFromBalRows([{ ...row, ban_enrich_postal: postal }], 'fra')).toThrow(
      'Invalid postal enrichment',
    )
  })
})
