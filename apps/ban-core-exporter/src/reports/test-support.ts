import type { ReportExportCommand, ReportExportRow } from './types.js'

export const reportExportCommand: ReportExportCommand = {
  id: '11111111-1111-4111-8111-111111111111',
  sourceId: 'fixture-producer',
  exportType: 'diff',
  departments: ['96'],
}

export const reportExportFixture = (overrides: Partial<ReportExportRow> = {}): ReportExportRow => ({
  id: '22222222-2222-4222-8222-222222222222',
  import_id: '33333333-3333-4333-8333-333333333333',
  source_id: 'fixture-producer',
  type: 'address',
  target_id: '44444444-4444-4444-8444-444444444444',
  district_id: '55555555-5555-4555-8555-555555555555',
  operation: 'update',
  status: 'pending',
  author: 'Organisation fictive',
  external_ref: 'fixture-1',
  reported_at: '2026-11-30T09:00:00+01:00',
  received_at: '2026-12-01T00:00:00.123Z',
  received_cursor: '2026-12-01 00:00:00.123456+00',
  updated_at: '2026-12-01T00:00:00.123Z',
  revision: 1,
  changes: { number: 1 },
  base: { number: 3, status: 'active' },
  proposal: { number: 1, status: 'active' },
  current: { number: 3, status: 'active', labels: [], positions: [] },
  position_mode: null,
  sort_rank: 2,
  ...overrides,
})
