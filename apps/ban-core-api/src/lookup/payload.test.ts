import { describe, expect, it } from 'vitest'

import type { LookupKind } from '@ban/shared-lib'

import { isLookupPayload } from './payload.js'
import { payloads } from './test-support.js'

describe('prepared V1 payload validation', () => {
  it.each(['district', 'toponym', 'address'] as LookupKind[])(
    'accepts a complete %s without rewriting it',
    (kind) => {
      const before = structuredClone(payloads[kind])
      expect(isLookupPayload(kind, payloads[kind])).toBe(true)
      expect(payloads[kind]).toEqual(before)
      expect(isLookupPayload(kind, { ...payloads[kind], banId: undefined })).toBe(false)
    },
  )
  it('accepts an isolated lieu-dit and nullable/absent optional historical fields', () => {
    expect(isLookupPayload('toponym', { ...payloads.toponym, type: 'lieu-dit', numeros: [] })).toBe(
      true,
    )
    expect(
      isLookupPayload('address', {
        ...payloads.address,
        suffixe: null,
        banIdSecondaryCommonToponyms: null,
        codeAncienneCommune: '',
        nomAncienneCommune: '',
      }),
    ).toBe(true)
  })
  it.each([
    ['district', { ...payloads.district, nbNumeros: -1 }],
    ['district', { ...payloads.district, voies: [{}] }],
    ['district', { ...payloads.district, codesPostaux: [96001] }],
    ['toponym', { ...payloads.toponym, commune: {} }],
    ['toponym', { ...payloads.toponym, numeros: [{}] }],
    ['address', { ...payloads.address, voie: {} }],
    ['address', { ...payloads.address, position: { type: 'Point', coordinates: [NaN, 46] } }],
    ['address', { ...payloads.address, positions: [] }],
    ['address', { ...payloads.address, certifie: 'true' }],
    ['address', { ...payloads.address, adressesOriginales: [] }],
  ] as [LookupKind, unknown][])('rejects incomplete or mistyped %s %#', (kind, payload) => {
    expect(isLookupPayload(kind, payload)).toBe(false)
  })
  it.each([
    ['address', { codePostal: 123 }],
    ['address', { displayBBox: 'invalid' }],
    ['address', { dateMAJ: {} }],
    ['address', { codeAncienneCommune: 42 }],
    ['address', { nomAncienneCommune: {} }],
    ['address', { adressesOriginales: [42] }],
    ['address', { voie: { ...(payloads.address.voie as object), idVoie: 42 } }],
    ['address', { commune: { ...(payloads.address.commune as object), departement: 42 } }],
    ['district', { departement: 42 }],
    ['district', { region: 'invalid' }],
    ['district', { idRevision: {} }],
    ['district', { dateRevision: {} }],
    ['district', { voies: [{ ...(payloads.district.voies as object[])[0], nbNumeros: '1' }] }],
    ['toponym', { numeros: [{ ...(payloads.toponym.numeros as object[])[0], codePostal: 123 }] }],
    ['toponym', { nomVoieAlt: [] }],
    ['toponym', { displayBBox: [1, 2, 3, '4'] }],
  ] as [LookupKind, Record<string, unknown>][])(
    'rejects declared optional fields with invalid types in %s %#',
    (kind, changes) => {
      expect(isLookupPayload(kind, { ...payloads[kind], ...changes })).toBe(false)
    },
  )
  it('rejects non-JSON and cyclic stored values without overflowing', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(isLookupPayload('address', { ...payloads.address, extra: new Date() })).toBe(false)
    expect(isLookupPayload('address', { ...payloads.address, extra: cyclic })).toBe(false)
    expect(isLookupPayload('address', { ...payloads.address, extra: Infinity })).toBe(false)
    let deep: Record<string, unknown> = {}
    for (let i = 0; i < 100; i++) deep = { child: deep }
    expect(isLookupPayload('address', { ...payloads.address, extra: deep })).toBe(true)
  })
})
