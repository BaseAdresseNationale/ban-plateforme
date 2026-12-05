import { describe, expect, it, vi } from 'vitest'

import { InvalidEnrichment, createEnrichmentMerger, requiredEnrichers } from './merge.js'

const message = (extra: Record<string, unknown> = {}) => ({
  id: 'fictive-bal',
  meta: { filename: 'fictive.csv' },
  rows: [{ __balRowIndex: 0, commune_insee: '96001', ...extra }],
})
const postal = {
  ban_enrich_postal: {
    status: 'matched',
    codes: ['96001'],
    labels: { '96001': 'COMMUNE FICTIVE' },
  },
}

describe('required enrichment join', () => {
  it('never publishes on elapsed time when the required postal result is absent', async () => {
    vi.useFakeTimers()
    try {
      const publish = vi.fn()
      const merger = createEnrichmentMerger(publish)
      for (const service of ['beautifier', 'target-key', 'old-district']) {
        expect(await merger.accept(message(), service)).toBe(false)
      }
      await vi.advanceTimersByTimeAsync(60_000)
      expect(publish).not.toHaveBeenCalled()
      expect(merger.pendingCount()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('joins postal fields and metadata after all enrichers complete, in any order', async () => {
    const publish = vi.fn().mockResolvedValue(undefined)
    const merger = createEnrichmentMerger(publish)
    await merger.accept(message(postal), 'postal-code')
    for (const service of ['old-district', 'target-key']) {
      await merger.accept(
        { ...message({ [`ban_enrich_${service}`]: 'fictive' }), meta: { other: service } },
        service,
      )
    }
    expect(await merger.accept(message({ ban_enrich_beautified_labels: [] }), 'beautifier')).toBe(
      true,
    )
    expect(publish).toHaveBeenCalledOnce()
    expect(publish.mock.calls[0][0]).toMatchObject({
      meta: { filename: 'fictive.csv', other: 'target-key' },
      rows: [postal],
    })
    expect(merger.pendingCount()).toBe(0)
  })

  it('retains the assembled result when publication fails and retries on redelivery', async () => {
    const publish = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined)
    const merger = createEnrichmentMerger(publish)
    for (const service of requiredEnrichers.slice(0, -1)) await merger.accept(message(), service)
    await expect(merger.accept(message(postal), 'postal-code')).rejects.toThrow('offline')
    expect(merger.pendingCount()).toBe(1)
    expect(await merger.accept(message(postal), 'postal-code')).toBe(true)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(merger.pendingCount()).toBe(0)
  })

  it('does not count unknown services or incomplete postal payloads as completed', async () => {
    const merger = createEnrichmentMerger(vi.fn())
    await expect(merger.accept(message(), 'unknown')).rejects.toBeInstanceOf(InvalidEnrichment)
    await expect(merger.accept(message(), 'postal-code')).rejects.toBeInstanceOf(InvalidEnrichment)
    expect(merger.pendingCount()).toBe(0)
  })

  it('rejects different row sets and duplicate indexes before mutating the join', async () => {
    const publish = vi.fn()
    const merger = createEnrichmentMerger(publish)
    await merger.accept(message(), 'beautifier')
    await expect(
      merger.accept({ ...message(), rows: [{ __balRowIndex: 1 }] }, 'target-key'),
    ).rejects.toThrow()
    await expect(
      merger.accept({ ...message(), rows: [message().rows[0], message().rows[0]] }, 'target-key'),
    ).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
  })
})
