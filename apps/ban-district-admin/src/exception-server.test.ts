import { describe, expect, it, vi } from 'vitest'

import { parseExceptionServerConfiguration, startExceptionServer } from './exception-server.js'

const token = 'synthetic_internal_token_0000000000000000'

describe('exception HTTP runtime', () => {
  it('defaults to loopback and an available ephemeral port', () => {
    expect(parseExceptionServerConfiguration({ DISTRICT_ADMIN_INTERNAL_TOKEN: token })).toEqual({
      token,
      host: '127.0.0.1',
      port: 0,
    })
  })

  it.each(['-1', '65536', 'NaN', '1.2'])('rejects invalid ports', (port) => {
    expect(() =>
      parseExceptionServerConfiguration({
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
        DISTRICT_ADMIN_HTTP_PORT: port,
      }),
    ).toThrow()
  })

  it('refuses missing configuration before loading the pool or starting any listener', async () => {
    const loadDatabase = vi.fn()
    await expect(startExceptionServer({}, { loadDatabase })).rejects.toThrow()
    await expect(
      startExceptionServer(
        { DISTRICT_ADMIN_INTERNAL_TOKEN: token, PG_URL: 'invalid' },
        { loadDatabase },
      ),
    ).rejects.toThrow()
    expect(loadDatabase).not.toHaveBeenCalled()
  })
})
