import { describe, expect, it, vi } from 'vitest'

import { createExceptionServiceClient, exceptionServiceConfiguration } from './client.js'

const token = 'synthetic_internal_token_0000000000000000'
const configuration = { origin: 'http://synthetic.invalid', token }
const envelope = (response: unknown) => ({
  date: '2026-01-01T00:00:00.000Z',
  status: 'success',
  message: 'Synthetic result',
  response,
})

describe('fixed administrative HTTP client', () => {
  it('requires complete explicit configuration and never invents a fallback service', () => {
    expect(exceptionServiceConfiguration({})).toBeUndefined()
    expect(
      exceptionServiceConfiguration({
        DISTRICT_ADMIN_INTERNAL_URL: configuration.origin,
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
      }),
    ).toEqual(configuration)
    expect(() => exceptionServiceConfiguration({ DISTRICT_ADMIN_INTERNAL_TOKEN: token })).toThrow()
  })

  it('does not expose malformed configuration input or credentials through the startup error', () => {
    let captured: unknown
    try {
      exceptionServiceConfiguration({
        DISTRICT_ADMIN_INTERNAL_URL: 'https://synthetic-user:synthetic-secret@',
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
      })
    } catch (error) {
      captured = error
    }
    expect(captured).toBeInstanceOf(Error)
    expect(captured).not.toHaveProperty('input')
    expect(captured).not.toHaveProperty('cause')
    expect(String(captured)).not.toContain('synthetic-secret')
  })

  it.each([
    'file:///tmp/test',
    'https://user:password@synthetic.invalid',
    'http://synthetic.invalid/other',
    'http://synthetic.invalid/?target=other',
    'http://synthetic.invalid/#fragment',
  ])('refuses an unsafe or ambiguous configured base', (origin) => {
    expect(() =>
      exceptionServiceConfiguration({
        DISTRICT_ADMIN_INTERNAL_URL: origin,
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
      }),
    ).toThrow()
  })

  it('uses only its own internal token and a fixed destination without redirects', async () => {
    const body = envelope(['96001'])
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ...body, privateField: 'discarded' }))
    expect(await createExceptionServiceClient(configuration, fetcher)()).toEqual({
      code: 200,
      body,
    })
    expect(fetcher).toHaveBeenCalledWith(
      'http://synthetic.invalid/internal/district/authorized/cogs',
      expect.objectContaining({
        method: 'GET',
        redirect: 'error',
        headers: { authorization: `Token ${token}` },
      }),
    )
  })

  it('encodes a literal code so it cannot change the path or host', async () => {
    const cog = '//other.invalid/private'
    const fetcher = vi.fn().mockResolvedValue(Response.json(envelope({ cog, isAuthorized: false })))
    await createExceptionServiceClient(configuration, fetcher)(cog)
    expect(fetcher.mock.calls[0][0]).toBe(
      'http://synthetic.invalid/internal/district/authorized/cogs/%2F%2Fother.invalid%2Fprivate',
    )
  })

  it.each([
    Response.json({}, { status: 500 }),
    Response.json(envelope({ cog: '96002', isAuthorized: true })),
    new Response('{invalid'),
    Response.json(envelope({ cog: '96001', isAuthorized: 'yes' })),
  ])('refuses invalid responses without relaying private content', async (response) => {
    const fetcher = vi.fn().mockResolvedValue(response)
    await expect(createExceptionServiceClient(configuration, fetcher)('96001')).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('bounds response size', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('x'.repeat(2 * 1024 * 1024 + 1)))
    await expect(createExceptionServiceClient(configuration, fetcher)()).rejects.toThrow()
  })

  it('uses its own service token for writes and only returns the expected counters', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json(
        envelope({
          insertedCount: 1,
          alreadyExist: 0,
          duplicatesInRequest: 1,
          private: 'discarded',
        }),
        { status: 201 },
      ),
    )
    const result = await createExceptionServiceClient(configuration, fetcher)(undefined, {
      method: 'POST',
      body: ['96001', '96001'],
    })
    expect(result.code).toBe(201)
    expect(result.body).toMatchObject({
      response: { insertedCount: 1, alreadyExist: 0, duplicatesInRequest: 1 },
    })
    expect(JSON.stringify(result.body)).not.toContain('private')
    expect(fetcher).toHaveBeenCalledWith(
      'http://synthetic.invalid/internal/district/authorized/cogs',
      expect.objectContaining({
        method: 'POST',
        body: '["96001","96001"]',
        headers: { authorization: `Token ${token}`, 'content-type': 'application/json' },
      }),
    )
  })

  it('forwards a removal once and preserves its counter contract', async () => {
    const counters = { deletedCount: 1, notFound: 1, duplicatesInRequest: 1 }
    const fetcher = vi.fn().mockResolvedValue(Response.json(envelope(counters)))
    const result = await createExceptionServiceClient(configuration, fetcher)(undefined, {
      method: 'DELETE',
      body: ['96001', '96001', '96002'],
    })
    expect(result.code).toBe(200)
    expect(result.body).toMatchObject({ response: counters })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[0][1].method).toBe('DELETE')
  })

  it.each([
    { insertedCount: -1, alreadyExist: 0, duplicatesInRequest: 0 },
    { insertedCount: 0.5, alreadyExist: 0, duplicatesInRequest: 0 },
    { insertedCount: 1 },
  ])('refuses invalid administrative write counters', async (response) => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(envelope(response), { status: 201 }))
    await expect(
      createExceptionServiceClient(configuration, fetcher)(undefined, {
        method: 'POST',
        body: ['96001'],
      }),
    ).rejects.toThrow()
  })
})
