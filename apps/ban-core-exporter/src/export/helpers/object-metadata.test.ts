import { describe, expect, it } from 'vitest'

import { objectMetadata } from './object-metadata.js'

describe('current object metadata', () => {
  it('normalizes long labels with the packaged abbreviation rules under Node.js', () => {
    expect(
      objectMetadata('toponym', {
        labels: [
          { isoCode: 'fra', value: 'Boulevard du Maréchal Jean Marie de Lattre de Tassigny' },
        ],
      }).labelAFNOR,
    ).toBe('BD MAL J M DE LATTRE DE TASSIGNY')
  })

  it('exports AFNOR, interoperability, cadastral and paired postal enrichments', () => {
    const raw = {
      labels: [{ isoCode: 'fra', value: 'Rue des Érables' }],
      meta: {
        source: 'BAL',
        insee: { cog: '96001' },
        interop: {
          balProvidedKey: 'fixture-bal',
          banComputedKey: 'fixture-ban',
          legacyCsvId: 'fixture-csv',
        },
        dgfip: { cadastre: ['960010000A0001'] },
        laPoste: {
          codePostal: [['96001', '96002']],
          libellesAcheminement: { '96001': 'COMMUNE FICTIVE', '96002': 'SECTEUR FICTIF' },
        },
      },
    }
    const original = structuredClone(raw)
    const meta = objectMetadata('address', raw)
    expect(meta).toEqual({
      labelAFNOR: 'RUE DES ERABLES',
      interop: raw.meta.interop,
      cadastreParcelIds: ['960010000A0001'],
      postalRouting: [
        { postalCode: '96001', routingLabel: 'COMMUNE FICTIVE' },
        { postalCode: '96002', routingLabel: 'SECTEUR FICTIF' },
      ],
    })
    expect(raw).toEqual(original)
    expect(meta).not.toHaveProperty('source')
    expect(meta).not.toHaveProperty('insee')
    expect(objectMetadata('district', raw)).not.toHaveProperty('cadastreParcelIds')
  })

  it('does not fabricate absent enrichment values or reuse an ambiguous routing label', () => {
    expect(objectMetadata('address', null)).toEqual({
      labelAFNOR: null,
      cadastreParcelIds: [],
      postalRouting: [],
    })
    expect(
      objectMetadata('address', {
        postalCodes: ['96001', '96002'],
        meta: { laPoste: { libelleAcheminement: 'AMBIGU' } },
      }),
    ).toMatchObject({
      postalRouting: [
        { postalCode: '96001', routingLabel: null },
        { postalCode: '96002', routingLabel: null },
      ],
    })
  })
})
