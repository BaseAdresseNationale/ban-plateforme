import { describe, expect, it, vi } from 'vitest'

import { createExceptionHandlers } from './handlers.js'

describe('public exception compatibility handlers', () => {
  it('preserves the validated service result', async () => {
    const result = { code: 200, body: { response: { cog: '96001', isAuthorized: true } } }
    const client = vi.fn().mockResolvedValue(result)
    expect(await createExceptionHandlers(client)('96001')).toBe(result)
    expect(client).toHaveBeenCalledWith('96001')
  })

  it('keeps transport failures generic and never retries a request implicitly', async () => {
    const client = vi.fn().mockRejectedValue(new Error('synthetic internal details'))
    const result = await createExceptionHandlers(client, () => new Date('2026-01-01T00:00:00Z'))()
    expect(result).toEqual({
      code: 500,
      body: {
        date: '2026-01-01T00:00:00.000Z',
        status: 'error',
        message: 'Internal server error',
        response: {},
      },
    })
    expect(client).toHaveBeenCalledOnce()
  })
})
