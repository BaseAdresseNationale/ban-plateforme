import { describe, expect, it } from 'vitest'

import { applyReportChanges, canonicalReportJson } from './report-proposal.js'

describe('report projection', () => {
  it('changes only the requested language, preserving others and the input', () => {
    const base = {
      labels: [
        { isoCode: 'fra', value: 'Rue' },
        { isoCode: 'eus', value: 'Kalea' },
      ],
    }
    expect(applyReportChanges(base, { labelChanges: { fra: 'Allée' } }).labels).toEqual([
      { isoCode: 'fra', value: 'Allée' },
      { isoCode: 'eus', value: 'Kalea' },
    ])
    expect(base.labels[0].value).toBe('Rue')
    expect(applyReportChanges(base, { labelChanges: { eus: null } }).labels).toEqual([
      { isoCode: 'fra', value: 'Rue' },
    ])
  })
  it('keeps secondary positions for a single position and replaces a complete list', () => {
    const base = { positions: ['main', 'second', 'second'], number: 12 }
    expect(applyReportChanges(base, { positions: ['new'] }, 'main').positions).toEqual([
      'new',
      'second',
      'second',
    ])
    expect(applyReportChanges(base, { positions: ['new', 'new'] }, 'all').positions).toEqual([
      'new',
      'new',
    ])
    expect(applyReportChanges(base, { number: 14 }).positions).toEqual(base.positions)
  })
  it('clears optional values without converting absent changes into deletions', () => {
    expect(applyReportChanges({ suffix: 'bis', number: 12 }, { suffix: null })).toEqual({
      number: 12,
    })
  })
  it('ignores object key order but preserves array order and duplicate positions', () => {
    expect(canonicalReportJson({ b: 2, a: 1 })).toBe(canonicalReportJson({ a: 1, b: 2 }))
    expect(canonicalReportJson([1, 2])).not.toBe(canonicalReportJson([2, 1]))
    expect(canonicalReportJson([1, 1])).not.toBe(canonicalReportJson([1]))
  })
})
