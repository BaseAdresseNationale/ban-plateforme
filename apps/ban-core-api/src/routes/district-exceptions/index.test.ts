import { describe, expect, it, vi } from 'vitest'

import { createDistrictExceptionsRouter, districtExceptionsRouterFromEnvironment } from './index.js'

describe('exception route construction', () => {
  it('does not make requests or listen while constructing its router', () => {
    const client = vi.fn()
    expect(createDistrictExceptionsRouter(client)).toBeTypeOf('function')
    expect(client).not.toHaveBeenCalled()
  })

  it('has no implicit environment activation', () => {
    expect(districtExceptionsRouterFromEnvironment({})).toBeUndefined()
    expect(() =>
      districtExceptionsRouterFromEnvironment({ DISTRICT_ADMIN_INTERNAL_TOKEN: 'short' }),
    ).toThrow()
  })

  it('refuses reuse of a public client credential as an internal service credential', () => {
    const token = '00000000-0000-4000-8000-000000000001'
    expect(() =>
      districtExceptionsRouterFromEnvironment({
        DISTRICT_ADMIN_INTERNAL_URL: 'http://synthetic.invalid',
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
        BAN_API_AUTHORIZED_TOKENS: token,
      }),
    ).toThrow('must be distinct')
  })
})
