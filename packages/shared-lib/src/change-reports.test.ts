import { describe, expect, it } from 'vitest'

import { reportSubmissionSchema } from './change-reports.js'

const id = '11111111-1111-4111-8111-111111111111'
const input = {
  type: 'address',
  operation: 'update',
  targetId: id,
  districtId: id,
  changes: { number: 12 },
}
describe('report submission contract', () => {
  it('accepts a bounded typed proposal and enforces UUIDv4', () => {
    expect(reportSubmissionSchema.safeParse(input).success).toBe(true)
    expect(
      reportSubmissionSchema.safeParse({ ...input, targetId: id.replace('8111', '0111') }).success,
    ).toBe(false)
  })
  it('rejects source impersonation, irrelevant fields and destructive disable payloads', () => {
    for (const value of [
      { ...input, sourceId: 'impostor' },
      { ...input, type: 'district' },
      { ...input, operation: 'disable' },
    ]) {
      expect(reportSubmissionSchema.safeParse(value).success).toBe(false)
    }
  })
  it('distinguishes per-language changes from an ambiguous labels replacement', () => {
    const changes = { labels: [{ isoCode: 'fra', value: 'Rue' }], labelChanges: { fra: 'Allée' } }
    expect(reportSubmissionSchema.safeParse({ ...input, changes }).success).toBe(false)
    expect(
      reportSubmissionSchema.safeParse({ ...input, changes: { labelChanges: { eus: null } } })
        .success,
    ).toBe(true)
  })
  it('requires a timezone and a coherent primary position request', () => {
    expect(
      reportSubmissionSchema.safeParse({ ...input, reportedAt: '2026-12-01T10:00:00' }).success,
    ).toBe(false)
    expect(
      reportSubmissionSchema.safeParse({ ...input, reportedAt: '2026-12-01T10:00:00+01:00' })
        .success,
    ).toBe(true)
  })
})
