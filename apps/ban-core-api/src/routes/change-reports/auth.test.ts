import type { NextFunction, Request, Response } from 'express'
import { describe, expect, it, vi } from 'vitest'

import {
  authenticateReport,
  createReportAuthenticator,
  reportTokenHash,
  requireReportPermission,
} from './auth.js'

const token = 'a'.repeat(32)
const response = () => {
  const res = { locals: {}, status: vi.fn(), json: vi.fn(), setHeader: vi.fn() }
  res.status.mockReturnValue(res)
  return { mock: res, res: res as unknown as Response }
}

describe('report authentication', () => {
  it('only sends the token fingerprint to SQL and checks active producer and token', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          source_id: 'demo-01',
          permissions: ['submit', 'read', 'review'],
        },
      ],
    })
    const principal = await createReportAuthenticator({ query })(token)
    expect(principal).toEqual({ sourceId: 'demo-01', permissions: ['submit', 'read'] })
    expect(query).toHaveBeenCalledWith(expect.stringContaining('s.active = true'), [
      reportTokenHash(token),
    ])
    expect(query.mock.calls[0][1]).not.toContain(token)
    expect(query.mock.calls[0][0]).toContain('t.active = true')
  })

  it('does not query malformed tokens and rejects an unknown or revoked token', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const authenticate = createReportAuthenticator({ query })
    expect(await authenticate('bad')).toBeNull()
    expect(query).not.toHaveBeenCalled()
    expect(await authenticate(token)).toBeNull()
  })

  it.each([undefined, 'Basic value', `Bearer ${token}, Bearer ${token}`])(
    'returns 401 before invoking authentication for invalid Authorization %s',
    async (header) => {
      const authenticate = vi.fn()
      const next = vi.fn()
      const { mock, res } = response()
      await authenticateReport(authenticate)({ get: () => header } as unknown as Request, res, next)
      expect(mock.status).toHaveBeenCalledWith(401)
      expect(mock.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer')
      expect(authenticate).not.toHaveBeenCalled()
      expect(next).not.toHaveBeenCalled()
    },
  )

  it('derives the source from credentials and applies independent permissions', async () => {
    const { mock, res } = response()
    const next = vi.fn()
    await authenticateReport(async () => ({ sourceId: 'demo-01', permissions: ['submit'] }))(
      { get: () => `Bearer ${token}` } as unknown as Request,
      res,
      next,
    )
    expect(next).toHaveBeenCalledOnce()
    requireReportPermission('read')({} as Request, res, next as NextFunction)
    expect(mock.status).toHaveBeenCalledWith(403)
    requireReportPermission('submit')({} as Request, res, next as NextFunction)
    expect(next).toHaveBeenCalledTimes(2)
  })

  it('sanitizes SQL errors and rejects unknown tokens', async () => {
    for (const authenticate of [
      async () => null,
      async () => {
        throw new Error('private database URI')
      },
    ]) {
      const { mock, res } = response()
      await authenticateReport(authenticate)(
        { get: () => `Bearer ${token}` } as unknown as Request,
        res,
        vi.fn(),
      )
      expect(mock.status).toHaveBeenCalledWith(expect.any(Number))
      expect(JSON.stringify(mock.json.mock.calls)).not.toContain('private database URI')
    }
  })
})
