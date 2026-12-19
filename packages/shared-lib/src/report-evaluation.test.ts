import { describe, expect, it } from 'vitest'

import { evaluateReport, requestedReportChanges } from './report-evaluation.js'

const targetId = '11111111-1111-4111-8111-111111111111'
const base = {
  id: targetId,
  status: 'active',
  number: 10,
  suffix: 'bis',
  labels: [
    { isoCode: 'fra', value: 'Rue' },
    { isoCode: 'eus', value: 'Kalea' },
  ],
  positions: ['entrance', 'secondary'],
}
const report = {
  type: 'address' as const,
  operation: 'update' as const,
  targetId,
  changes: { number: 12 },
  base,
  positionMode: null,
}
describe('report reevaluation', () => {
  it('keeps independent changes while detecting satisfied and conflicting proposals', () => {
    const current = { ...base, suffix: 'ter' }
    const pending = evaluateReport(current, report)
    expect(pending.status).toBe('pending')
    expect(pending.proposal).toMatchObject({ number: 12, suffix: 'ter' })
    expect(evaluateReport({ ...current, number: 12 }, report).status).toBe('obsolete')
    expect(evaluateReport({ ...current, number: 14 }, report).status).toBe('conflict')
  })
  it('tracks languages independently and preserves translations introduced later', () => {
    const current = { ...base, labels: [...base.labels, { isoCode: 'bre', value: 'Straed' }] }
    const result = evaluateReport(current, {
      ...report,
      changes: { labelChanges: { fra: 'Allée' } },
    })
    expect(result.status).toBe('pending')
    expect(result.proposal?.labels).toContainEqual({ isoCode: 'bre', value: 'Straed' })
  })
  it('only considers the primary position when a single row was supplied', () => {
    const change = { ...report, positionMode: 'main' as const, changes: { positions: ['new'] } }
    const result = evaluateReport({ ...base, positions: ['entrance', 'changed-secondary'] }, change)
    expect(result.status).toBe('pending')
    expect(result.proposal?.positions).toEqual(['new', 'changed-secondary'])
    expect(evaluateReport({ ...base, positions: ['different', 'secondary'] }, change).status).toBe(
      'conflict',
    )
  })
  it('detects an already disabled target and never revives an obsolete report', () => {
    expect(
      evaluateReport({ ...base, status: 'disabled' }, { ...report, operation: 'disable' }).status,
    ).toBe('obsolete')
    expect(evaluateReport(null, report).status).toBe('conflict')
    expect(evaluateReport({ ...base, number: 14 }, { ...report, status: 'obsolete' }).status).toBe(
      'obsolete',
    )
  })
  it('removes copied contextual fields once, before subsequent BAN changes', () => {
    expect(
      requestedReportChanges(
        base,
        {
          number: 12,
          suffix: 'bis',
          labelChanges: { fra: 'Rue', eus: null },
          positions: ['entrance'],
        },
        'main',
      ),
    ).toEqual({ number: 12, labelChanges: { eus: null } })
  })
})
