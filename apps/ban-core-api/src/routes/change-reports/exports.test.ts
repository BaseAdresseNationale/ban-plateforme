import type { Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'

import { createReportExportHandlers, reportExportDepartments } from './exports.js'

const id = '11111111-1111-4111-8111-111111111111'
const request = (params = {}, query = {}) => ({ params, query }) as unknown as Request
const response = () => {
  const mock = {
    locals: { reportPrincipal: { sourceId: 'demo-01', permissions: ['read'] } },
    status: vi.fn(),
    json: vi.fn(),
  }
  mock.status.mockReturnValue(mock)
  return { mock, res: mock as unknown as Response }
}

describe('report exports HTTP contract', () => {
  it('bounds the department selection and rejects national or malformed selection', () => {
    expect(reportExportDepartments('96,2A,96')).toEqual(['96', '2A'])
    for (const invalid of [
      '',
      '*',
      '96001',
      '96,',
      Array.from({ length: 11 }, () => '96').join(','),
    ]) {
      expect(() => reportExportDepartments(invalid)).toThrow()
    }
  })

  it.each(['full', 'diff'] as const)(
    'creates a durable %s job with source and no temporal window',
    async (type) => {
      const query = vi.fn().mockResolvedValue({ rows: [] })
      const { mock, res } = response()
      await createReportExportHandlers({ query }).enqueue(type)(request({ dep: '96' }), res)
      expect(mock.status).toHaveBeenCalledWith(202)
      expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO ban.report_export'), [
        expect.any(String),
        'demo-01',
        type,
        ['96'],
      ])
      await createReportExportHandlers({ query }).enqueue(type)(
        request({ dep: '96' }, { from: '2026-01-01' }),
        res,
      )
      expect(mock.status).toHaveBeenLastCalledWith(400)
      expect(query).toHaveBeenCalledTimes(1)
    },
  )

  it('restricts export status to the requesting producer', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const { mock, res } = response()
    await createReportExportHandlers({ query }).get(request({ exportId: id }), res)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('source_id = $2'), [id, 'demo-01'])
    expect(mock.status).toHaveBeenCalledWith(404)
  })

  it('sanitizes storage failures', async () => {
    const query = vi.fn().mockRejectedValue(new Error('private DB URI'))
    const { mock, res } = response()
    await createReportExportHandlers({ query }).enqueue('full')(request({ dep: '96' }), res)
    expect(mock.status).toHaveBeenCalledWith(503)
    expect(JSON.stringify(mock.json.mock.calls)).not.toContain('private DB URI')
  })
})
