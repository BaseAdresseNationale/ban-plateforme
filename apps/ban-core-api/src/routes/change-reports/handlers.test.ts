import type { Request, Response } from 'express'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createReportHandlers } from './handlers.js'
import type { ReportImportJob, ReportRepository } from './types.js'

const id = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'
const submission = {
  type: 'address',
  operation: 'update',
  targetId: id,
  districtId: otherId,
  author: 'Organisation déclarée',
  externalRef: 'local-reference',
  changes: { number: 12 },
}
const job: ReportImportJob = {
  id,
  sourceId: 'demo-01',
  status: 'pending',
  format: 'json',
  total: 0,
  accepted: 0,
  errors: [],
  receivedAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
}
const repository = {
  createImport: vi.fn<ReportRepository['createImport']>(),
  getImport: vi.fn<ReportRepository['getImport']>(),
  list: vi.fn<ReportRepository['list']>(),
  get: vi.fn<ReportRepository['get']>(),
}
const handlers = createReportHandlers(repository)
const request = (input: Record<string, unknown> = {}) =>
  ({
    params: {},
    query: {},
    body: submission,
    is: (type: string) => type === 'application/json',
    ...input,
  }) as unknown as Request
const response = () => {
  const mock = {
    locals: { reportPrincipal: { sourceId: 'demo-01', permissions: ['submit', 'read'] } },
    status: vi.fn(),
    json: vi.fn(),
  }
  mock.status.mockReturnValue(mock)
  return { mock, res: mock as unknown as Response }
}

describe('change report handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    repository.createImport.mockResolvedValue(job)
    repository.getImport.mockResolvedValue(job)
    repository.list.mockResolvedValue({ items: [], nextCursor: null })
    repository.get.mockResolvedValue(null)
  })

  it('durably accepts a single JSON proposal and imposes the authenticated source', async () => {
    const { mock, res } = response()
    await handlers.submit(request(), res)
    expect(mock.status).toHaveBeenCalledWith(202)
    expect(repository.createImport).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'demo-01',
        format: 'json',
        payload: JSON.stringify(submission),
      }),
    )
    expect(mock.json).toHaveBeenCalledWith(
      expect.objectContaining({
        response: {
          id,
          status: 'pending',
          format: 'json',
        },
      }),
    )
  })

  it.each([
    { ...submission, sourceId: 'forged' },
    { ...submission, ban_report_source: 'forged' },
    { ...submission, reportedAt: '2026-12-01T10:00:00' },
    { ...submission, changes: { number: null } },
    { ...submission, changes: { unknown: 'value' } },
    { ...submission, operation: 'disable', changes: { number: 12 } },
    {
      ...submission,
      positionMode: 'all',
      changes: {
        positions: [
          {
            type: 'entrance',
            geometry: { type: 'Point', coordinates: [2, 48] },
          },
        ],
      },
    },
    [],
    Array.from({ length: 1001 }, () => submission),
  ])('rejects invalid envelopes or batches before any durable acceptance', async (body) => {
    const { mock, res } = response()
    await handlers.submit(request({ body }), res)
    expect(mock.status).toHaveBeenCalledWith(400)
    expect(repository.createImport).not.toHaveBeenCalled()
  })

  it('accepts a bounded JSON batch and rejects unknown query parameters and MIME types', async () => {
    let responsePair = response()
    await handlers.submit(
      request({ body: [submission, { ...submission, targetId: otherId }] }),
      responsePair.res,
    )
    expect(responsePair.mock.status).toHaveBeenCalledWith(202)
    responsePair = response()
    await handlers.submit(request({ query: { source: 'forged' } }), responsePair.res)
    expect(responsePair.mock.status).toHaveBeenCalledWith(400)
    responsePair = response()
    await handlers.submit(request({ is: () => false }), responsePair.res)
    expect(responsePair.mock.status).toHaveBeenCalledWith(415)
  })

  it('accepts UTF-8 CSV and NDJSON as durable imports, not successful writes', async () => {
    for (const mime of ['text/csv', 'application/x-ndjson']) {
      const { mock, res } = response()
      await handlers.upload(
        request({
          is: (type: string) => type === mime,
          body: Buffer.from('toponyme;numero\nÉcole;12\n'),
        }),
        res,
      )
      expect(mock.status).toHaveBeenCalledWith(202)
      expect(repository.createImport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          format: mime === 'text/csv' ? 'csv' : 'ndjson',
          sourceId: 'demo-01',
        }),
      )
    }
  })

  it('accepts multipart files and refuses extra fields, invalid UTF-8 or an empty file', async () => {
    const base = {
      is: (type: string) => type === 'multipart/form-data',
      body: {},
      file: { originalname: 'reports.csv', buffer: Buffer.from('a;b\n1;2') },
    }
    const good = response()
    await handlers.upload(request(base), good.res)
    expect(good.mock.status).toHaveBeenCalledWith(202)
    for (const input of [
      { ...base, body: { source: 'forged' } },
      { ...base, body: { format: 'xml' } },
      { ...base, file: { ...base.file, buffer: Buffer.from([0xff]) } },
      { ...base, file: { ...base.file, buffer: Buffer.alloc(0) } },
    ]) {
      const pair = response()
      await handlers.upload(request(input), pair.res)
      expect(pair.mock.status).toHaveBeenCalledWith(400)
    }
  })

  it('never exposes storage errors as successful acceptance or raw SQL', async () => {
    repository.createImport.mockRejectedValue(new Error('private SQL URI'))
    const { mock, res } = response()
    await handlers.submit(request(), res)
    expect(mock.status).toHaveBeenCalledWith(503)
    expect(JSON.stringify(mock.json.mock.calls)).not.toContain('private SQL URI')
  })

  it('scopes import status to its source and returns 404 for another source', async () => {
    const pair = response()
    await handlers.getImport(request({ params: { importId: id } }), pair.res)
    expect(repository.getImport).toHaveBeenCalledWith(id, 'demo-01')
    repository.getImport.mockResolvedValue(null)
    await handlers.getImport(request({ params: { importId: id } }), pair.res)
    expect(pair.mock.status).toHaveBeenLastCalledWith(404)
  })

  it('passes validated commune, status and UUID cursor filters and caps pagination', async () => {
    const { mock, res } = response()
    await handlers.list(
      request({
        query: {
          commune_insee: '96001',
          status: 'pending',
          limit: '100',
          cursor: id,
        },
      }),
      res,
    )
    expect(repository.list).toHaveBeenCalledWith({
      communeInsee: '96001',
      status: 'pending',
      limit: 100,
      cursor: id,
    })
    expect(mock.status).toHaveBeenCalledWith(200)
    for (const query of [
      { limit: '101' },
      { limit: '-1' },
      { cursor: 'bad' },
      { commune_insee: ['96001'] },
      { commune_insee: '960' },
      { status: 'accepted' },
      { from: '2026-01-01' },
    ]) {
      const pair = response()
      await handlers.list(request({ query }), pair.res)
      expect(pair.mock.status).toHaveBeenCalledWith(400)
    }
  })

  it('returns not found or unavailable for individual reports without leaking SQL', async () => {
    const pair = response()
    await handlers.get(request({ params: { reportId: id } }), pair.res)
    expect(pair.mock.status).toHaveBeenCalledWith(404)
    repository.get.mockRejectedValue(new Error('private SQL URI'))
    await handlers.get(request({ params: { reportId: id } }), pair.res)
    expect(pair.mock.status).toHaveBeenLastCalledWith(503)
    expect(JSON.stringify(pair.mock.json.mock.calls)).not.toContain('private SQL URI')
  })
})
