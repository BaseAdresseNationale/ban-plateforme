import { describe, expect, it, vi } from 'vitest'

import { memoryStore, message } from './merge.fixture.js'
import {
  InvalidEnrichment,
  createEnrichmentMerger,
  parseEnrichment,
  requiredEnrichers,
} from './merge.js'

describe('five required enrichment join', () => {
  it('never publishes on elapsed time when a required result is absent', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn(),
        state = memoryStore(),
        merger = createEnrichmentMerger(publish, state.store)
      for (const service of requiredEnrichers.filter((name) => name !== 'postal-code'))
        expect(await merger.accept(message(), service)).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(publish).not.toHaveBeenCalled()
      expect(state.pendingCount()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })
  it('joins owned postal and administrative fields after all five enrichers, preserving base metadata', async () => {
    const publish = vi.fn().mockResolvedValue(undefined),
      state = memoryStore(),
      merger = createEnrichmentMerger(publish, state.store)
    for (const service of ['postal-code', 'old-district', 'target-key', 'ban-district-admin'])
      await merger.accept(message(), service)
    expect(await merger.accept(message(), 'beautifier')).toBe(true)
    expect(publish).toHaveBeenCalledOnce()
    expect(state.pendingCount()).toBe(0)
    expect(publish.mock.calls[0][0]).toMatchObject({
      meta: { filename: 'synthetic.csv' },
      enrichment: { completed: [...requiredEnrichers] },
      rows: [
        {
          ban_enrich_postal: { codes: ['96001'] },
          ban_enrich_administrative_context: { revision: 1 },
        },
      ],
    })
  })
  it('keeps assembled data after a publication failure and resumes with a new merger instance', async () => {
    const publish = vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(undefined),
      state = memoryStore()
    const merger = createEnrichmentMerger(publish, state.store)
    for (const service of requiredEnrichers.slice(0, -1)) await merger.accept(message(), service)
    await expect(merger.accept(message(), requiredEnrichers.at(-1) ?? '')).rejects.toThrow(
      'offline',
    )
    expect(state.pendingCount()).toBe(1)
    expect(
      await createEnrichmentMerger(publish, state.store).accept(message(), 'ban-district-admin'),
    ).toBe(true)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(state.pendingCount()).toBe(0)
  })
  it('does not count unknown services or incomplete postal payloads as completed', async () => {
    const state = memoryStore(),
      merger = createEnrichmentMerger(vi.fn(), state.store)
    await expect(merger.accept(message(), 'unknown')).rejects.toBeInstanceOf(InvalidEnrichment)
    await expect(
      merger.accept(message({ ban_enrich_postal: undefined }), 'postal-code'),
    ).rejects.toBeInstanceOf(InvalidEnrichment)
    expect(state.pendingCount()).toBe(0)
  })
  it('rejects source row-set, identity, metadata and duplicate-index mismatches before publication', async () => {
    const state = memoryStore(),
      publish = vi.fn(),
      merger = createEnrichmentMerger(publish, state.store)
    await merger.accept(message(), 'beautifier')
    await expect(merger.accept(message({ __balRowIndex: 1 }), 'target-key')).rejects.toThrow()
    await expect(
      merger.accept(
        message({ id_ban_adresse: '00000000-0000-4000-8000-000000000099' }),
        'target-key',
      ),
    ).rejects.toThrow()
    await expect(
      merger.accept(message({}, { filename: 'different.csv' }), 'target-key'),
    ).rejects.toThrow()
    const duplicate = message()
    duplicate.rows.push(duplicate.rows[0])
    await expect(merger.accept(duplicate, 'target-key')).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
  })
  it('does not overwrite one actor fields from stale copies sent by another actor', async () => {
    const state = memoryStore(),
      publish = vi.fn().mockResolvedValue(undefined),
      merger = createEnrichmentMerger(publish, state.store)
    await merger.accept(
      message({
        ban_enrich_postal: { status: 'matched', codes: ['96002'], labels: { '96002': 'FICTIF B' } },
      }),
      'postal-code',
    )
    for (const service of requiredEnrichers.filter((name) => name !== 'postal-code'))
      await merger.accept(message(), service)
    expect(publish.mock.calls[0][0].rows[0].ban_enrich_postal.codes).toEqual(['96002'])
  })
  it('does not republish a completed job and serializes concurrent final ownership', async () => {
    const state = memoryStore(),
      publish = vi.fn().mockResolvedValue(undefined),
      merger = createEnrichmentMerger(publish, state.store)
    for (const service of requiredEnrichers) await merger.accept(message(), service)
    await Promise.all(requiredEnrichers.map((service) => merger.accept(message(), service)))
    expect(publish).toHaveBeenCalledOnce()
  })
})

describe('old-district completion field types', () => {
  it.each([
    { ban_enrich_old_district_code: 42, ban_enrich_old_district_name: {} },
    ...['ban_enrich_old_district_code', 'ban_enrich_old_district_name'].flatMap((field) =>
      [42, 0, true, false, {}, []].map((value) => ({ [field]: value })),
    ),
  ])('refuses non-string old-district fields before persisting a completion (%j)', (extra) => {
    expect(() => parseEnrichment(message(extra), 'old-district')).toThrow(InvalidEnrichment)
  })
  it.each([
    {},
    { ban_enrich_old_district_code: undefined, ban_enrich_old_district_name: undefined },
    { ban_enrich_old_district_code: null, ban_enrich_old_district_name: null },
    { ban_enrich_old_district_code: '', ban_enrich_old_district_name: '' },
    { ban_enrich_old_district_code: '96000', ban_enrich_old_district_name: null },
    {
      ban_enrich_old_district_code: '96000',
      ban_enrich_old_district_name: 'Ancienne commune fictive',
    },
  ])('accepts a nominal result or an explicit absence without inventing fields (%j)', (extra) => {
    const input = message(extra)
    expect(parseEnrichment(input, 'old-district')).toEqual(input)
  })
})
