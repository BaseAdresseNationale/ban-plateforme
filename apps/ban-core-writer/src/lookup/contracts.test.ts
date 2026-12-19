import { describe, expect, it } from 'vitest'

import { canonicalJson, parseReadyBal, sourceHash } from './contracts.js'
import { fixtureBal, fixtureRow } from './test-support/fixture.js'

describe('required enrichment completion', () => {
  it('requires every named completion and a matching source fingerprint', () => {
    const bal = fixtureBal()
    expect(parseReadyBal(bal)).toEqual(bal)
    for (const name of bal.enrichment.completed)
      expect(() =>
        parseReadyBal({
          ...bal,
          enrichment: {
            ...bal.enrichment,
            completed: bal.enrichment.completed.filter((item) => item !== name),
          },
        }),
      ).toThrow()
    expect(() => parseReadyBal({ ...bal, rows: [fixtureRow({ numero: 13 })] })).toThrow()
  })
  it('ignores enrichment overlays in the source hash but preserves raw row identity', () => {
    expect(sourceHash('fixture', [fixtureRow()])).toBe(
      sourceHash('fixture', [
        fixtureRow({ ban_enrich_postal: { status: 'not-found', codes: [], labels: {} } }),
      ]),
    )
    expect(sourceHash('fixture', [fixtureRow()])).not.toBe(
      sourceHash('fixture', [fixtureRow({ __balRowIndex: 1 })]),
    )
    expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }))
  })
})
