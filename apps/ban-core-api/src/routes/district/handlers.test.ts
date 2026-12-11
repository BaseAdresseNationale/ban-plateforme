import { describe, expect, it, vi } from 'vitest'

import { type DistrictResponse, createDistrictReadHandlers } from './handlers.js'
import type { PublicDistrict } from './repository.js'

const id = '00000000-0000-4000-8000-000000096001'
const date = new Date('2026-01-03T10:00:00Z')
const district: PublicDistrict = { id, labels: [], updateDate: date, meta: null, isActive: false }
const createResponse = () => {
  const response: DistrictResponse = { status: vi.fn(), json: vi.fn() }
  vi.mocked(response.status).mockReturnValue(response)
  return response
}
const fixture = () => {
  const repository = {
    findById: vi.fn().mockResolvedValue(district),
    findByCog: vi.fn().mockResolvedValue([district]),
    findCounts: vi
      .fn()
      .mockResolvedValue({ districtID: id, commonToponymCount: 0, addressCount: 0 }),
  }
  return {
    repository,
    handlers: createDistrictReadHandlers(repository, () => date),
    res: createResponse(),
  }
}

describe('district read handlers', () => {
  it('preserves the UUID response envelope and inactive objects', async () => {
    const { repository, handlers, res } = fixture()
    await handlers.byId({ params: { districtID: id } }, res)
    expect(repository.findById).toHaveBeenCalledWith(id)
    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith({
      date,
      status: 'success',
      message: 'District successfully retrieved',
      response: district,
    })
    expect(JSON.parse(JSON.stringify(vi.mocked(res.json).mock.calls[0][0])).date).toBe(
      date.toISOString(),
    )
  })

  it('preserves the COG array without selecting one active district', async () => {
    const { handlers, res } = fixture()
    await handlers.byCog({ params: { cog: '96001' } }, res)
    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith({
      date,
      status: 'success',
      message: 'Districts successfully retrieved',
      response: [district],
    })
  })

  it('returns the legacy 404 for unknown UUID/COG', async () => {
    const { repository, handlers, res } = fixture()
    repository.findById.mockResolvedValue(undefined)
    repository.findByCog.mockResolvedValue([])
    for (const [handler, params] of [
      [handlers.byId, { districtID: id }],
      [handlers.byCog, { cog: '96001' }],
    ] as const) {
      await handler({ params }, res)
      expect(res.status).toHaveBeenLastCalledWith(404)
      expect(res.json).toHaveBeenLastCalledWith({
        date,
        status: 'error',
        message: 'Request ID unknown',
        response: {},
      })
    }
  })

  it('rejects a missing parameter with the legacy 400 envelope', async () => {
    const { handlers, res } = fixture()
    for (const handler of [handlers.byId, handlers.byCog]) {
      await handler({ params: {} }, res)
      expect(res.status).toHaveBeenLastCalledWith(400)
      expect(res.json).toHaveBeenLastCalledWith({
        date,
        status: 'error',
        message: 'Wrong request format',
        response: {},
      })
    }
  })

  it('keeps the legacy 500 when PostgreSQL rejects an invalid UUID', async () => {
    const { repository, handlers, res } = fixture()
    repository.findById.mockRejectedValue(new Error('invalid input syntax for type uuid'))
    await handlers.byId({ params: { districtID: "invalid' OR true --" } }, res)
    expect(repository.findById).toHaveBeenCalledWith("invalid' OR true --")
    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.json).toHaveBeenCalledWith({
      date,
      status: 'error',
      message: 'Internal server error',
      response: {},
    })
  })

  it('never exposes SQL errors from either read', async () => {
    const { repository, handlers, res } = fixture()
    repository.findById.mockRejectedValue(new Error('SQL private password'))
    repository.findByCog.mockRejectedValue(new Error('SQL private password'))
    await handlers.byId({ params: { districtID: id } }, res)
    await handlers.byCog({ params: { cog: '96001' } }, res)
    expect(res.status).toHaveBeenLastCalledWith(500)
    expect(JSON.stringify(vi.mocked(res.json).mock.calls)).not.toContain('password')
  })
  it('returns numeric zero counts for an existing inactive commune', async () => {
    const { repository, handlers, res } = fixture()
    await handlers.counts({ params: { districtID: id } }, res)
    expect(repository.findCounts).toHaveBeenCalledWith(id)
    expect(repository.findById).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith({
      date,
      status: 'success',
      message: 'District counts successfully retrieved',
      response: { districtID: id, commonToponymCount: 0, addressCount: 0 },
    })
  })

  it('preserves unknown, missing and failed count responses without exposing database errors', async () => {
    const { repository, handlers, res } = fixture()
    repository.findCounts.mockResolvedValueOnce(undefined)
    await handlers.counts({ params: { districtID: id } }, res)
    expect(res.status).toHaveBeenLastCalledWith(404)
    await handlers.counts({ params: {} }, res)
    expect(res.status).toHaveBeenLastCalledWith(400)
    repository.findCounts.mockRejectedValueOnce(new Error('SQL private password'))
    await handlers.counts({ params: { districtID: 'invalid-uuid' } }, res)
    expect(res.status).toHaveBeenLastCalledWith(500)
    expect(res.json).toHaveBeenLastCalledWith({
      date,
      status: 'error',
      message: 'Internal server error',
      response: {},
    })
  })
})
