import { describe, expect, it } from 'vitest'

import { banPgAddressSchema } from './address.model.js'

describe('address persistence validation', () => {
  it('retains the enriched metadata and original projected coordinates through validation', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const meta = {
      ban: { source: 'BAL' },
      insee: { cog: '96001' },
      dgfip: { cadastre: ['960010000A0001'] },
      laPoste: { codePostal: ['96001'], libellesAcheminement: { '96001': 'COMMUNE FICTIVE' } },
    }
    const geometry = {
      type: 'Point',
      coordinates: [2, 48],
      legalMapProjection: { system: 'EPSG:2154', coordinates: [712345.6789, 6601234.5678] },
    }
    const parsed = banPgAddressSchema.parse({
      id,
      districtID: id,
      mainCommonToponymID: id,
      secondaryCommonToponymIDs: [],
      labels: [],
      number: 10,
      certified: true,
      positions: [{ type: 'entrée', geometry }],
      meta,
      updateDate: new Date('2026-01-01T00:00:00Z'),
    })
    expect(parsed.meta).toEqual(meta)
    expect(parsed.positions[0]).toEqual({ type: 'entrance', geometry })
  })
})
