import { describe, expect, it } from 'vitest'

import { InvalidReportExportCommand, parseReportExportCommand } from './command.js'
import { reportExportCommand } from './test-support.js'

describe('report export command', () => {
  it('normalizes bounded department selections without temporal parameters', () => {
    expect(
      parseReportExportCommand({
        ...reportExportCommand,
        departments: ['97', '2A', '97', '31'],
      }).departments,
    ).toEqual(['2A', '31', '97'])
    expect(parseReportExportCommand(JSON.stringify(reportExportCommand))).toEqual(
      reportExportCommand,
    )
  })

  it.each([
    { ...reportExportCommand, id: '../invalid' },
    { ...reportExportCommand, departments: [] },
    { ...reportExportCommand, departments: ['../../'] },
    { ...reportExportCommand, departments: Array(11).fill('31') },
    { ...reportExportCommand, from: '2026-01-01' },
    { ...reportExportCommand, sourceId: '' },
    '{invalid',
  ])('rejects invalid commands instead of treating them as empty exports', (value) => {
    expect(() => parseReportExportCommand(value)).toThrow(InvalidReportExportCommand)
  })
})
