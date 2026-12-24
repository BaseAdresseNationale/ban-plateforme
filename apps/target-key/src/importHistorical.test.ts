import { describe, expect, it } from 'vitest'

import { prepareHistoricalImport } from './importHistorical.js'

const toponym = '00000000-0000-4000-8000-000000000001'
const commune = { cog: '96001', complete: true, pseudoCodes: [], published: [] }
const prepare = (entry: Record<string, unknown> = {}) =>
  prepareHistoricalImport({ source: 'archive-fictive-1', communes: [{ ...commune, ...entry }] })[0]

describe('historical target-key import plan', () => {
  it('retains existing codes, joins aliases and deduplicates matches', () => {
    const pseudoCodes = [
      { codeVoie: 'abc123', nomVoie: 'Rue Renommée' },
      { codeVoie: 'ABC123', nomVoie: 'RUE  RENOMMÉE ' },
    ]
    const published = [
      { idVoie: '96001_abc123', nomVoie: 'Rue Actuelle', toponymId: toponym },
      { idVoie: '96001_123A', nomVoie: 'Voie FANTOIR' },
    ]
    const plan = prepare({ pseudoCodes, published })
    expect(plan.issues).toEqual({})
    expect(plan.codeCaseVariants).toBe(1)
    expect(plan.codes).toEqual([
      { code: '123a', aliases: ['voie fantoir'], toponyms: [] },
      { code: 'abc123', aliases: ['rue actuelle', 'rue renommée'], toponyms: [toponym] },
    ])
    expect(prepare({ pseudoCodes: [...pseudoCodes].reverse(), published }).source).toBe(plan.source)
    expect(prepare({ pseudoCodes }).source).not.toBe(plan.source)
  })

  it('counts each mixed-case code once across both sources regardless of order', () => {
    const pseudoCodes = [
      { codeVoie: 'AbC1', nomVoie: 'Voie fictive A' },
      { codeVoie: 'abc1', nomVoie: 'Voie fictive B' },
      { codeVoie: 'ABC1', nomVoie: 'Voie fictive C' },
      { codeVoie: 'B002', nomVoie: 'Voie fictive D' },
    ]
    const published = [{ idVoie: '96001_b002', nomVoie: 'Voie fictive E' }]
    const plan = prepare({ pseudoCodes, published })
    expect(plan.codeCaseVariants).toBe(2)
    expect(prepare({ pseudoCodes: [...pseudoCodes].reverse(), published })).toEqual(plan)
    const normalized = prepare({
      pseudoCodes: pseudoCodes.map((r) => ({ ...r, codeVoie: r.codeVoie.toLowerCase() })),
      published,
    })
    expect(normalized.codeCaseVariants).toBe(0)
    expect(normalized.source).toBe(plan.source)
  })

  it('treats case variants as one code without merging distinct toponym IDs', () => {
    const other = '00000000-0000-4000-8000-000000000002'
    const published = [
      { idVoie: '96001_AB12', nomVoie: 'Voie A', toponymId: toponym },
      { idVoie: '96001_ab12', nomVoie: 'Voie A', toponymId: toponym },
      { idVoie: '96001_Ab12', nomVoie: 'Voie B', toponymId: other },
    ]
    const plan = prepare({ published })
    expect(plan.issues).toEqual({})
    expect(plan.codeCaseVariants).toBe(1)
    expect(plan.codes).toEqual([
      { code: 'ab12', aliases: ['voie a', 'voie b'], toponyms: [toponym, other] },
    ])
    const conflict = prepare({
      published: [published[0], { ...published[2], idVoie: '96001_cd34', toponymId: toponym }],
    })
    expect(conflict.issues).toEqual({ 'ambiguous-toponym': 1 })
  })

  it('checks the current commune on pseudo codes independently of the former commune', () => {
    const road = { codeVoie: 'abc123', nomVoie: 'Rue Haute', codeAncienneCommune: '96002' }
    expect(prepare({ pseudoCodes: [{ ...road, codeCommune: commune.cog }] }).issues).toEqual({})
    const plan = prepare({ pseudoCodes: [{ ...road, codeCommune: '96002' }] })
    expect(plan.issues).toEqual({ 'foreign-road-prefix': 1 })
    expect(plan.codes).toEqual([])
  })

  it('reports both ambiguous associations and incompatible published prefixes', () => {
    const plan = prepare({
      pseudoCodes: [
        { codeVoie: 'abc123', nomVoie: 'Rue Haute', codeAncienneCommune: '96002' },
        { codeVoie: 'abc456', nomVoie: 'rue haute', codeAncienneCommune: '96003' },
      ],
      published: [
        { idVoie: '96001_abc123', nomVoie: 'Rue Haute', toponymId: toponym },
        { idVoie: '96001_abc456', nomVoie: 'Rue Haute', toponymId: toponym },
        { idVoie: '96002_z123', nomVoie: 'Autre commune' },
      ],
    })
    expect(plan.issues).toEqual({
      'ambiguous-label': 1,
      'ambiguous-toponym': 1,
      'foreign-road-prefix': 1,
    })
  })

  it('accepts homonyms only when each label and code pair has a confirmed binding', () => {
    const first = { idVoie: '96001_ab12', nomVoie: 'Rue Haute', toponymId: toponym }
    const second = { idVoie: '96001_CD34', nomVoie: ' RUE  HAUTE ' }
    const identified = { ...second, toponymId: '00000000-0000-4000-8000-000000000002' }
    const pseudoCodes = [{ codeVoie: 'cd34', nomVoie: 'rue haute' }]
    const plan = prepare({ pseudoCodes, published: [first, second, identified] })
    expect(plan.issues).toEqual({})
    expect(plan.codes).toEqual([
      { code: 'ab12', aliases: ['rue haute'], toponyms: [toponym] },
      { code: 'cd34', aliases: ['rue haute'], toponyms: [identified.toponymId] },
    ])
    expect(prepare({ pseudoCodes, published: [identified, second, first] })).toEqual(plan)
    for (const published of [
      [first],
      [first, second],
      [first, { ...identified, nomVoie: 'Autre nom' }],
      [first, identified, { ...second, idVoie: '96001_ef56' }],
    ]) {
      expect(prepare({ pseudoCodes, published }).issues).toEqual({ 'ambiguous-label': 1 })
    }
  })

  it('requires explicit completeness and rejects a normalized oversized alias', () => {
    expect(prepare().issues).toEqual({})
    expect(prepare({ complete: false }).issues).toEqual({ 'incomplete-source': 1 })
    expect(
      prepare({ pseudoCodes: [{ codeVoie: 'abc123', nomVoie: 'İ'.repeat(257) }] }).issues,
    ).toEqual({ 'invalid-road': 1 })
  })

  it('rejects duplicate communes before applying any import', () => {
    expect(() =>
      prepareHistoricalImport({ source: 'archive-fictive-1', communes: [commune, commune] }),
    ).toThrow('Invalid or duplicate commune')
  })
})
