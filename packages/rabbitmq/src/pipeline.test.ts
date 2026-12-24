import { describe, expect, it, vi } from 'vitest'

vi.mock('dotenv', () => {
  throw new Error('Pure entry must not load dotenv')
})

describe('pure pipeline entry', () => {
  it('measures serialized UTF-8 bytes including JSON escapes and accepts the exact ceiling', async () => {
    const { fitsBalMessage, maxBalMessageBytes } = await import('./pipeline.js')
    expect(maxBalMessageBytes).toBe(134_217_728)
    const value = { text: 'é\n' }
    expect(fitsBalMessage(value, 15)).toBe(true)
    expect(fitsBalMessage(value, 14)).toBe(false)
  })

  it('exposes existing names and defaults without environment initialization', async () => {
    const pipeline = await import('./pipeline.js')
    expect(pipeline.routingKeys.balEnrichedTargetKey).toBe('bal.enriched.target-key')
    expect(pipeline.rabbitQueues.service('target-key')).toBe('ban.target-key')
    expect(pipeline.queueOptions).toEqual({ durable: true })
  })
})
