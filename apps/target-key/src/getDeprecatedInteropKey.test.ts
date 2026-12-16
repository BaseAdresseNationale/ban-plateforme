import { describe, expect, it } from 'vitest'

import { getDeprecatedInteropKey } from './getDeprecatedInteropKey.js'

const row = { commune_insee: '96001', id_voie: '0123', numero: '12' }

describe('getDeprecatedInteropKey', () => {
  it('preserves the historical composition when all parts are available', () => {
    expect(getDeprecatedInteropKey({ ...row, cle_interop: 'autre-cle' }, '.BIS')).toBe(
      '96001_0123_12.BIS',
    )
  })

  it.each(['commune_insee', 'id_voie', 'numero'] as const)(
    'uses a supplied key when %s is unavailable',
    (field) => {
      expect(
        getDeprecatedInteropKey({ ...row, [field]: undefined, cle_interop: 'cle-fournie' }, ''),
      ).toBe('cle-fournie')
    },
  )

  it.each(['commune_insee', 'id_voie', 'numero'] as const)(
    'does not invent a key when %s is unavailable',
    (field) => {
      expect(getDeprecatedInteropKey({ ...row, [field]: undefined }, '')).toBeUndefined()
    },
  )
})
