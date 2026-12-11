import { describe, expect, it, vi } from 'vitest'

import {
  createExceptionRepository,
  exceptionAddQuery,
  exceptionHasQuery,
  exceptionListQuery,
  exceptionLockQuery,
  exceptionRemoveQuery,
  insertExceptionEventQuery,
  parseExceptionCog,
  parseExceptionCogs,
} from './exceptions.js'

describe('communal transfer exception registry', () => {
  it('accepts synthetic and Corsican codes without interpreting an official millesime', () => {
    expect(parseExceptionCog('96001')).toBe('96001')
    expect(parseExceptionCog('2A999')).toBe('2A999')
    expect(parseExceptionCogs(['96001', '96001'])).toEqual(['96001', '96001'])
  })

  it.each([undefined, null, [], {}, ['a'], [96001], ['96001', null], Array(1001).fill('96001')])(
    'rejects an invalid or oversized write input',
    (input) => expect(() => parseExceptionCogs(input)).toThrow(),
  )

  it('returns the sorted database list with only public commune codes', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ cog: '2A999' }, { cog: '96001' }] })
    const repository = createExceptionRepository({ query, connect: vi.fn() })
    expect(await repository.list()).toEqual(['2A999', '96001'])
    expect(query).toHaveBeenCalledWith(exceptionListQuery)
    expect(exceptionListQuery).toContain('ORDER BY cog')
  })

  it('uses a bound parameter and preserves unknown-code false results', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ cog: '96001' }] })
      .mockResolvedValue({ rows: [] })
    const repository = createExceptionRepository({ query, connect: vi.fn() })
    expect(await repository.has('96001')).toBe(true)
    expect(await repository.has('96002')).toBe(false)
    expect(await repository.has("unknown'code")).toBe(false)
    expect(query).toHaveBeenNthCalledWith(1, exceptionHasQuery, ['96001'])
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('adds only effective changes and atomically stores one notification for each', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql === exceptionAddQuery ? [{ cog: '96003' }] : [],
    }))
    const release = vi.fn()
    const database = { query, connect: vi.fn().mockResolvedValue({ query, release }) }
    const eventId = '00000000-0000-4000-8000-000000000001'
    const now = () => new Date('2026-01-01T00:00:00Z')
    const repository = createExceptionRepository(database, now, () => eventId)
    expect(await repository.add(['96001', '96003', '96003'])).toEqual({
      insertedCount: 1,
      alreadyExist: 1,
      duplicatesInRequest: 1,
    })
    expect(query).toHaveBeenCalledWith(exceptionLockQuery)
    expect(query).toHaveBeenCalledWith(exceptionAddQuery, [['96001', '96003']])
    expect(query).toHaveBeenCalledWith(insertExceptionEventQuery, [
      eventId,
      JSON.stringify({
        schemaVersion: 1,
        eventId,
        producer: 'ban-district-admin',
        type: 'district.exception.added',
        occurredAt: now().toISOString(),
        severity: 'info',
        cog: '96003',
        message: 'Exception de transfert ajoutée',
      }),
    ])
    expect(query).toHaveBeenLastCalledWith('COMMIT')
    expect(release).toHaveBeenCalledOnce()
  })

  it('does not notify a no-op and rejects malformed writes before opening a transaction', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const connect = vi.fn().mockResolvedValue({ query, release: vi.fn() })
    const repository = createExceptionRepository({ query, connect })
    await expect(repository.add(['invalid'])).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
    expect(await repository.add(['96001', '96001'])).toEqual({
      insertedCount: 0,
      alreadyExist: 1,
      duplicatesInRequest: 1,
    })
    expect(query).not.toHaveBeenCalledWith(insertExceptionEventQuery, expect.anything())
  })

  it('rolls back the registry change if event persistence fails', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql === insertExceptionEventQuery) throw new Error('synthetic event failure')
      return { rows: sql === exceptionAddQuery ? [{ cog: '96001' }] : [] }
    })
    const release = vi.fn()
    const repository = createExceptionRepository({
      query,
      connect: vi.fn().mockResolvedValue({ query, release }),
    })
    await expect(repository.add(['96001'])).rejects.toThrow('synthetic event failure')
    expect(query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(release).toHaveBeenCalledOnce()
  })

  it('removes only present codes and uses the same transaction/outbox guarantees', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql === exceptionRemoveQuery ? [{ cog: '96001' }] : [],
    }))
    const release = vi.fn()
    const repository = createExceptionRepository({
      query,
      connect: vi.fn().mockResolvedValue({ query, release }),
    })
    expect(await repository.remove(['96001', '96002', '96001'])).toEqual({
      deletedCount: 1,
      notFound: 1,
      duplicatesInRequest: 1,
    })
    expect(query).toHaveBeenCalledWith(exceptionRemoveQuery, [['96001', '96002']])
    const call = query.mock.calls.find(([sql]) => sql === insertExceptionEventQuery)
    expect(call).toBeDefined()
    expect(query).toHaveBeenLastCalledWith('COMMIT')
    expect(release).toHaveBeenCalledOnce()
  })

  it('does not notify a missing-code removal and rejects invalid input', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const connect = vi.fn().mockResolvedValue({ query, release: vi.fn() })
    const repository = createExceptionRepository({ query, connect })
    await expect(repository.remove([])).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
    expect(await repository.remove(['96001', '96001'])).toEqual({
      deletedCount: 0,
      notFound: 1,
      duplicatesInRequest: 1,
    })
    expect(query).not.toHaveBeenCalledWith(insertExceptionEventQuery, expect.anything())
  })
})
