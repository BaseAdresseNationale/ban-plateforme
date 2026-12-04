import { describe, expect, it, vi } from 'vitest'

import { reportTokenHash } from './auth.js'
import { provisionReportTokens, reportSourceConfiguration } from './tokens.js'

describe('report token provisioning', () => {
  it('accepts documented source definitions and rejects unsafe or duplicate definitions', () => {
    const source = { id: 'demo-01', label: 'Producteur fictif', permissions: ['submit', 'read'] }
    expect(reportSourceConfiguration([source])).toEqual([source])
    for (const input of [
      [],
      [source, source],
      [{ ...source, permissions: ['review'] }],
      [{ ...source, id: 'bad source' }],
      [{ ...source, token: 'supplied' }],
    ]) {
      expect(() => reportSourceConfiguration(input)).toThrow()
    }
  })

  it('stores only fingerprints, preserves existing sources and returns one-time secrets', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ active: true }] })
    const token = 's'.repeat(32)
    const issued = await provisionReportTokens(
      { query },
      [{ id: 'demo-01', label: 'Producteur fictif', permissions: ['submit'] }],
      () => token,
    )
    expect(issued).toEqual([{ sourceId: 'demo-01', token, permissions: ['submit'] }])
    expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT (id) DO NOTHING'), [
      'demo-01',
      'Producteur fictif',
    ])
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO ban.report_token'),
      [reportTokenHash(token), 'demo-01', ['submit']],
    )
    expect(JSON.stringify(query.mock.calls)).not.toContain(token)
  })

  it('does not reactivate an inactive producer or persist malformed generated tokens', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ active: false }] })
    const source = [
      { id: 'demo-01', label: 'Producteur fictif', permissions: ['read'] as ['read'] },
    ]
    await expect(provisionReportTokens({ query }, source, () => 's'.repeat(32))).rejects.toThrow()
    expect(query).toHaveBeenCalledTimes(2)
    query.mockClear()
    await expect(provisionReportTokens({ query }, source, () => 'bad')).rejects.toThrow()
    expect(query).not.toHaveBeenCalled()
  })
})
