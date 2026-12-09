import { describe, expect, it } from 'vitest'

import { getLabelsFromRow } from './labels.js'

describe('BAL labels', () => {
  it('keeps the primary label and the languages of translated columns', () => {
    expect(
      getLabelsFromRow(
        { voie_nom: 'Voie fictive', voie_nom_bre: 'Hent', __balRowIndex: 2 },
        'voie_nom',
        'fra',
      ),
    ).toEqual([
      { isoCode: 'fra', value: 'Voie fictive' },
      { isoCode: 'bre', value: 'Hent' },
    ])
  })
  it('keeps an absent or empty primary label absent', () => {
    expect(getLabelsFromRow({}, 'voie_nom', 'fra')).toEqual([])
    expect(getLabelsFromRow({ voie_nom: '' }, 'voie_nom', 'fra')).toEqual([])
  })
  it('rejects non-string labels at the CSV column boundary', () => {
    expect(() => getLabelsFromRow({ voie_nom: {} }, 'voie_nom', 'fra')).toThrow(
      'Expected a BAL label string',
    )
    expect(() => getLabelsFromRow({ voie_nom_bre: [] }, 'voie_nom', 'fra')).toThrow(
      'Expected a BAL label string',
    )
  })
})
