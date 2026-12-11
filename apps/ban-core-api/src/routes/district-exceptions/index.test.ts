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
})
