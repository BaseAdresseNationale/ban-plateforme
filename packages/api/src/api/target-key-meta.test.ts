import { describe, expect, it } from 'vitest'

import {
  interopMetaSchema,
  interopSelectionSchema,
  targetKeyBanMetaSchema,
} from './target-key-meta.js'

describe('narrow target-key persistence metadata', () => {
  it('keeps empty raw source but rejects an empty computed or retained value', () => {
    expect(interopMetaSchema.parse({ balProvidedKey: '' })).toEqual({ balProvidedKey: '' })
    expect(interopMetaSchema.safeParse({ banComputedKey: '' }).success).toBe(false)
    expect(interopSelectionSchema.safeParse({ retainedKey: '' }).success).toBe(false)
  })
  it('does not allow arbitrary internal fields or empty synthetic target keys', () => {
    expect(
      targetKeyBanMetaSchema.parse({ targetKeys: ['synthetic'], arbitrary: 'ignored' }),
    ).toEqual({ targetKeys: ['synthetic'] })
    expect(targetKeyBanMetaSchema.safeParse({ targetKeys: [''] }).success).toBe(false)
    expect(targetKeyBanMetaSchema.parse({})).toEqual({})
  })
})

it('preserves explicit deprecated legacy identifiers without accepting empty or oversized IDs', () => {
  expect(targetKeyBanMetaSchema.parse({ legacyDeprecatedId: '96001_a001_00012' })).toEqual({
    legacyDeprecatedId: '96001_a001_00012',
  })
  expect(targetKeyBanMetaSchema.safeParse({ legacyDeprecatedId: '' }).success).toBe(false)
  expect(targetKeyBanMetaSchema.safeParse({ legacyDeprecatedId: 'a'.repeat(513) }).success).toBe(
    false,
  )
})
