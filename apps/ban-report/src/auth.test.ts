import { expect, it } from 'vitest'

import { authorized, validInternalToken } from './auth.js'

const token = 'fictional-internal-token-000000000000'
it('accepts the configured token only, independently from public authorization', () => {
  expect(authorized(`Token ${token}`, token)).toBe(true)
  for (const header of [undefined, `Bearer ${token}`, `Token ${token} `, `Token ${'x'.repeat(36)}`])
    expect(authorized(header, token)).toBe(false)
  expect(validInternalToken('short')).toBe(false)
  expect(authorized(`Token ${token}`, '')).toBe(false)
})
