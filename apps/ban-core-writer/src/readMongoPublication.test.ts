import type { Db } from 'mongodb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  hasManifest: vi.fn().mockResolvedValue(false),
  collection: vi.fn(),
  find: vi.fn(),
  rows: vi.fn(),
}))
vi.mock('./mongoPublication.js', () => ({
  createMongoPublication: () => ({ readActive: mocks.active, hasManifest: mocks.hasManifest }),
}))

import { readMongoPublication } from './readMongoPublication.js'

const db = { collection: mocks.collection } as unknown as Db
const active = {
  manifest: { version: 'fictive' },
  districts: [],
  commonToponyms: [],
  addresses: [{ number: '0' }],
}

describe('active publication reader adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.active.mockReset().mockResolvedValue(null)
    mocks.rows.mockReset().mockResolvedValue([{ number: 'legacy' }])
    mocks.find.mockReturnValue({ toArray: mocks.rows })
    mocks.collection.mockReturnValue({ find: mocks.find })
  })
  it('uses the complete version without opening legacy collections', async () => {
    mocks.active.mockResolvedValueOnce(active)
    expect(await readMongoPublication(db, '96001')).toEqual({
      mode: 'versioned',
      complete: true,
      ...active,
    })
    expect(mocks.collection).not.toHaveBeenCalled()
  })
  it('labels inherited data as unverified without changing it', async () => {
    const result = await readMongoPublication(db, '96001')
    expect(result.mode).toBe('legacy')
    expect(result.complete).toBe(false)
    expect(result.addresses[0].number).toBe('legacy')
    expect(mocks.find).toHaveBeenCalledTimes(3)
    expect(mocks.find).toHaveBeenCalledWith({ 'meta.insee.cog': '96001' })
  })
  it('gives priority to an activation during the inherited read', async () => {
    mocks.active.mockResolvedValueOnce(null).mockResolvedValueOnce(active)
    expect(await readMongoPublication(db, '96001')).toEqual({
      mode: 'versioned',
      complete: true,
      ...active,
    })
    expect(mocks.find).toHaveBeenCalledTimes(3)
  })
  it('uses the same COG in active and inherited lookups', async () => {
    expect((await readMongoPublication(db, ' \t96001\u00a0')).mode).toBe('legacy')
    expect(mocks.active.mock.calls).toEqual([['96001'], ['96001']])
    expect(mocks.find).toHaveBeenCalledTimes(3)
    expect(mocks.find).toHaveBeenCalledWith({ 'meta.insee.cog': '96001' })
  })
  it('does not expose legacy records for a retired code', async () => {
    mocks.hasManifest.mockResolvedValueOnce(true)
    const result = await readMongoPublication(db, '96001')
    expect(result.mode).toBe('retired')
    expect(result.addresses).toEqual([])
    expect(mocks.collection).not.toHaveBeenCalled()
  })
  it('does not hide an active-read failure behind inherited data', async () => {
    mocks.active.mockRejectedValueOnce(new Error('Synthetic read failure'))
    await expect(readMongoPublication(db, '96001')).rejects.toThrow('read failure')
    expect(mocks.collection).not.toHaveBeenCalled()
  })
})
