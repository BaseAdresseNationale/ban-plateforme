import { describe, expect, it, vi } from 'vitest'

import {
  createExceptionRepository,
  exceptionHasQuery,
  exceptionListQuery,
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
})
