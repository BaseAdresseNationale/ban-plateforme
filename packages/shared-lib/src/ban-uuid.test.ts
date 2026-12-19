import { expect, it } from 'vitest'

import { canonicalBanUuid } from './ban-uuid.js'

it('unifies UUID spelling without changing opaque identifiers', () => {
  expect(canonicalBanUuid('00000000-ABCD-4000-8000-000000000001')).toBe(
    '00000000-abcd-4000-8000-000000000001',
  )
  expect(canonicalBanUuid('OPAQUE-id')).toBe('OPAQUE-id')
})
