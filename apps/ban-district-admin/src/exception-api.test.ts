import { describe, expect, it, vi } from 'vitest'

import { createExceptionApi, exceptionInternalPath, parseExceptionToken } from './exception-api.js'

const token = 'synthetic_internal_token_0000000000000000'
const now = () => new Date('2026-01-01T00:00:00Z')
const fixture = () => {
  const repository = {
    list: vi.fn().mockResolvedValue(['96001']),
    has: vi.fn().mockResolvedValue(true),
  }
  return { repository, handle: createExceptionApi(repository, token, now) }
}

describe('internal exception API', () => {
  it.each(['', undefined, 'short', 'x'.repeat(129), 'a token with whitespace'])(
    'rejects invalid secrets',
    (value) => {
      expect(() => parseExceptionToken(value)).toThrow()
    },
  )

  it.each([undefined, `Bearer ${token}`, `Token ${'x'.repeat(40)}`, `Token ${token} `])(
    'rejects authentication before accessing the registry',
    async (authorization) => {
      const { handle, repository } = fixture()
      expect(
        (await handle({ method: 'GET', pathname: exceptionInternalPath, authorization })).code,
      ).toBe(401)
      expect(repository.list).not.toHaveBeenCalled()
    },
  )

  it('preserves the legacy list envelope and message', async () => {
    const { handle } = fixture()
    expect(
      await handle({
        method: 'GET',
        pathname: exceptionInternalPath,
        authorization: `Token ${token}`,
      }),
    ).toEqual({
      code: 200,
      body: {
        date: now().toISOString(),
        status: 'success',
        message: 'Authorized COGs successfully retrieved',
        response: ['96001'],
      },
    })
  })

  it('preserves unknown code consultation without requiring an official commune', async () => {
    const { handle, repository } = fixture()
    repository.has.mockResolvedValue(false)
    expect(
      (
        await handle({
          method: 'GET',
          pathname: `${exceptionInternalPath}/unknown`,
          authorization: `Token ${token}`,
        })
      ).body,
    ).toMatchObject({
      response: { cog: 'unknown', isAuthorized: false },
    })
  })

  it('does not expose errors from SQL or credentials', async () => {
    const { handle, repository } = fixture()
    repository.list.mockRejectedValue(new Error('synthetic private SQL detail'))
    const result = await handle({
      method: 'GET',
      pathname: exceptionInternalPath,
      authorization: `Token ${token}`,
    })
    expect(result.code).toBe(500)
    expect(result.body).toMatchObject({ message: 'Internal server error', response: {} })
    expect(JSON.stringify(result)).not.toContain('private SQL')
  })

  it('refuses malformed encodings and unrelated paths', async () => {
    const { handle } = fixture()
    expect(
      (
        await handle({
          method: 'GET',
          pathname: `${exceptionInternalPath}/%xx`,
          authorization: `Token ${token}`,
        })
      ).code,
    ).toBe(400)
    expect(
      (
        await handle({
          method: 'GET',
          pathname: `${exceptionInternalPath}/extra/path`,
          authorization: `Token ${token}`,
        })
      ).code,
    ).toBe(404)
  })

  it('preserves the add result and its exact legacy success message', async () => {
    const repository = {
      list: vi.fn(),
      has: vi.fn(),
      add: vi.fn().mockResolvedValue({ insertedCount: 1, alreadyExist: 2, duplicatesInRequest: 1 }),
    }
    const handle = createExceptionApi(repository, token, now)
    const result = await handle({
      method: 'POST',
      pathname: exceptionInternalPath,
      authorization: `Token ${token}`,
      body: ['96001'],
    })
    expect(result).toEqual({
      code: 201,
      body: {
        date: now().toISOString(),
        status: 'success',
        message: '1 COG(s) successfully authorized, 2 already existed, 1 duplicates in request',
        response: { insertedCount: 1, alreadyExist: 2, duplicatesInRequest: 1 },
      },
    })
    expect(repository.add).toHaveBeenCalledWith(['96001'])
  })

  it('preserves removal counters and the legacy response message', async () => {
    const repository = {
      list: vi.fn(),
      has: vi.fn(),
      remove: vi.fn().mockResolvedValue({ deletedCount: 1, notFound: 2, duplicatesInRequest: 1 }),
    }
    const handle = createExceptionApi(repository, token, now)
    const result = await handle({
      method: 'DELETE',
      pathname: exceptionInternalPath,
      authorization: `Token ${token}`,
      body: ['96001'],
    })
    expect(result).toEqual({
      code: 200,
      body: {
        date: now().toISOString(),
        status: 'success',
        message: '1 COG(s) successfully removed, 2 not found, 1 duplicates in request',
        response: { deletedCount: 1, notFound: 2, duplicatesInRequest: 1 },
      },
    })
    expect(repository.remove).toHaveBeenCalledWith(['96001'])
  })
})
