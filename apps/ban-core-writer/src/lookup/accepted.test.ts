import { describe, expect, it } from 'vitest'

import type { BalRow } from '@ban/rabbitmq'

import { acceptedLookupMessage } from './accepted.js'
import { parseReadyBal } from './contracts.js'
import { fixtureAdmin, fixtureBal, fixtureIds, fixtureRow } from './test-support/fixture.js'

describe('lookup after the canonical writer accepts a BAL', () => {
  it('keeps canonical order, normalizes identifiers and preserves zero', () => {
    const uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const rows = [
      fixtureRow({ id_ban_adresse: uuid.toUpperCase(), commune_insee: ' 96001 ', numero: '0' }),
    ] as BalRow[]
    const message = acceptedLookupMessage({ id: fixtureBal().id, rows }, '28')
    expect(parseReadyBal(message)).toMatchObject({
      canonicalRank: 28,
      rows: [{ id_ban_adresse: uuid, commune_insee: '96001', numero: '0' }],
    })
  })

  it.each(['', '  ', undefined, null])(
    'skips the whole incomplete commune for numero %j',
    (numero) => {
      const first = fixtureRow() as BalRow
      const unsupported = {
        ...first,
        id_ban_commune: fixtureIds[3],
        ban_enrich_administrative_context: { ...fixtureAdmin, districtId: fixtureIds[3] },
      }
      const result = acceptedLookupMessage(
        { id: 'synthetic', rows: [first, unsupported, { ...unsupported, numero } as BalRow] },
        '29',
      )
      expect(result?.rows).toHaveLength(1)
      expect(result?.rows[0].id_ban_commune).toBe(first.id_ban_commune)
      expect(
        acceptedLookupMessage({ id: 'fallback', rows: [{ ...first, id_ban_commune: '' }] }, '30'),
      ).toBeUndefined()
    },
  )
})
