import { describe, expect, it } from 'vitest'

import { administrativeFixture } from './administrative-context.fixture.js'
import { getBanObjectsFromBalRows } from './helper.js'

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
