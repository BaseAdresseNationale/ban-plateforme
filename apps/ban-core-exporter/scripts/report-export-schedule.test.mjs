import { describe, expect, it, vi } from 'vitest'

import { requestScheduledReportExports, scheduledReportExports } from './report-export-schedule.mjs'

describe('report export scheduling', () => {
  it('requests a weekly DIFF and the monthly FULL on the first Paris Monday', () => {
    expect(scheduledReportExports(new Date('2026-12-07T02:00:00Z'))).toEqual(['full', 'diff'])
    expect(scheduledReportExports(new Date('2026-12-14T02:00:00Z'))).toEqual(['diff'])
    expect(scheduledReportExports(new Date('2026-12-06T02:00:00Z'))).toEqual([])
    expect(scheduledReportExports(new Date('2026-11-01T23:15:00Z'))).toEqual(['full', 'diff'])
  })

  it('sends the token only in the Authorization header and refuses redirects', async () => {
    const request = vi.fn().mockResolvedValue({ status: 202 })
    const env = {
      BAN_REPORT_API_URL: 'https://ban.example.test',
      BAN_REPORT_TOKEN: 'test-only-fake-token',
      BAN_REPORT_DEPARTMENTS: '31,2A',
    }
    await expect(requestScheduledReportExports(env, ['--type', 'diff'], request)).resolves.toEqual([
      'diff',
    ])
    expect(String(request.mock.calls[0][0])).toBe(
      'https://ban.example.test/api/data/change-reports/diff/31,2A',
    )
    expect(request.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: 'Bearer test-only-fake-token' },
      redirect: 'error',
    })
  })

  it('fails rejected requests rather than reporting export success', async () => {
    const env = { BAN_REPORT_TOKEN: 'test-only-fake-token', BAN_REPORT_DEPARTMENTS: '96' }
    await expect(
      requestScheduledReportExports(
        env,
        ['--type', 'full'],
        vi.fn().mockResolvedValue({ status: 403 }),
      ),
    ).rejects.toThrow('not accepted')
    await expect(
      requestScheduledReportExports(
        { ...env, BAN_REPORT_API_URL: 'http://remote.test' },
        ['--type', 'full'],
        vi.fn(),
      ),
    ).rejects.toThrow('HTTPS')
  })
})
