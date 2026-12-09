import assert from 'node:assert/strict'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (
  message: { fields: { routingKey: string } },
  content: unknown,
  ack: () => void,
) => Promise<void>
const mocks = vi.hoisted(() => ({
  on: vi.fn<(event: string, handler: Handler) => void>(),
  publish: vi.fn(),
  create: vi.fn(),
}))
vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.create } } }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balEnriched: 'input' },
  publications: { ready: 'output' },
}))

describe('merger asynchronous publication', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    mocks.on.mockReset()
    mocks.publish.mockReset().mockResolvedValue(undefined)
    mocks.create.mockReset().mockResolvedValue({
      subscribe: vi.fn().mockResolvedValue({ on: mocks.on }),
      publish: mocks.publish,
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function listener() {
    await import('./index.js')
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return callback
  }
  const content = { id: 'synthetic-bal', rows: [{ __balRowIndex: 0, voie_nom: 'Voie fictive' }] }

  it('publishes once when all enrichments arrive and cancels the fallback', async () => {
    const handle = await listener()
    const ack = vi.fn()
    for (const enricher of ['beautifier', 'target-key', 'old-district']) {
      await handle({ fields: { routingKey: `bal.enriched.${enricher}` } }, content, ack)
    }
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.publish).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledTimes(3)
    expect(process.exit).not.toHaveBeenCalled()
  })

  it('handles a failed fallback publication explicitly as a fatal failure', async () => {
    const handle = await listener()
    mocks.publish.mockRejectedValueOnce(new Error('Synthetic publish failure'))
    await handle({ fields: { routingKey: 'bal.enriched.beautifier' } }, content, vi.fn())
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.publish).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledWith('[merger] Échec de publication partielle', {
      code: 'UNKNOWN',
    })
    expect(process.exit).toHaveBeenCalledWith(1)
  })

  it.each([
    ['ECONNRESET', 'ECONNRESET'],
    ['EPIPE', 'EPIPE'],
    ['synthetic-private-code', 'UNKNOWN'],
  ])('logs an allowlisted transport code for %s without raw error data', async (code, expected) => {
    const handle = await listener()
    const error = Object.assign(new Error('Synthetic private diagnostic'), { code })
    mocks.publish.mockRejectedValueOnce(error)
    await handle({ fields: { routingKey: 'bal.enriched.beautifier' } }, content, vi.fn())
    await vi.advanceTimersByTimeAsync(5000)
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '[merger] Échec de publication partielle',
      {
        code: expected,
      },
    )
    const diagnostic = JSON.stringify(vi.mocked(console.error).mock.calls)
    expect(diagnostic).not.toContain(error.message)
    expect(diagnostic).not.toContain(content.id)
    expect(diagnostic).not.toContain('synthetic-private-code')
    expect(process.exit).toHaveBeenCalledExactlyOnceWith(1)
  })
})
