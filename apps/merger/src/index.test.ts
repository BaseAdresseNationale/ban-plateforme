import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'

import type { Db } from 'mongodb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryStore, message } from './merge.fixture.js'

type Acknowledge = (error?: Error, recovery?: Record<string, unknown>) => void
type Handler = (
  message: { fields: { routingKey: string }; properties: { headers: Record<string, unknown> } },
  content: unknown,
  acknowledge: Acknowledge,
) => void

const mocks = vi.hoisted(() => ({
  on: vi.fn<(event: string, handler: Handler) => void>(),
  publish: vi.fn(),
  create: vi.fn(),
  shutdown: vi.fn(),
  createStore: vi.fn(),
}))
vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.create } } }))
vi.mock('./durable.js', () => ({ createMongoEnrichmentStore: mocks.createStore }))

it('imports merger without opening a network connection or loading runtime configuration', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `
    import net from 'node:net'
    net.Server.prototype.listen = () => { throw new Error('Unexpected listen') }
    net.Socket.prototype.connect = () => { throw new Error('Unexpected connection') }
    await import('./src/index.ts')
    console.log('IMPORT_OK')
  `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})

describe('merger asynchronous publication', () => {
  let session: EventEmitter & { abort: ReturnType<typeof vi.fn> }
  beforeEach(() => {
    vi.resetModules()
    mocks.createStore.mockReturnValue({ ...memoryStore().store, initialize: async () => {} })
    vi.useFakeTimers()
    mocks.on.mockReset()
    session = Object.assign(new EventEmitter(), { abort: vi.fn() })
    mocks.publish.mockReset().mockResolvedValue(session)
    mocks.shutdown.mockReset().mockResolvedValue(undefined)
    mocks.create.mockReset().mockResolvedValue({
      config: {
        publications: Object.fromEntries(
          ['ready', 'mergerRetry', 'mergerFailed'].map((name) => [
            name,
            { confirm: true, options: { mandatory: true, persistent: true } },
          ]),
        ),
      },
      on: vi.fn(),
      subscribe: vi.fn().mockResolvedValue({ on: mocks.on }),
      publish: mocks.publish,
      shutdown: mocks.shutdown,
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
    const { startMerger } = await import('./index.js')
    const stop = await startMerger({ db: {} as Db })
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return { callback, stop }
  }
  const content = message()
  const enrichers = [
    'beautifier',
    'target-key',
    'old-district',
    'postal-code',
    'ban-district-admin',
  ]
  async function deliver(callback: Handler, acknowledge: Acknowledge) {
    for (const enricher of enrichers) {
      callback(
        { fields: { routingKey: `bal.enriched.${enricher}` }, properties: { headers: {} } },
        content,
        acknowledge,
      )
      await vi.advanceTimersByTimeAsync(0)
    }
  }

  it('publishes once after all five enrichments and waits for confirmation before the final ACK', async () => {
    const { callback, stop } = await listener()
    const acknowledge = vi.fn()
    await deliver(callback, acknowledge)
    expect(mocks.publish).toHaveBeenCalledOnce()
    expect(acknowledge).toHaveBeenCalledTimes(4)
    session.emit('success')
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.publish).toHaveBeenCalledOnce()
    expect(acknowledge).toHaveBeenCalledTimes(5)
    expect(acknowledge.mock.calls.every((args) => args.length === 0)).toBe(true)
    expect(process.exit).not.toHaveBeenCalled()
    await stop()
    expect(mocks.shutdown).toHaveBeenCalledOnce()
  })

  it('requests retry instead of acknowledging a failed confirmed publication', async () => {
    const { callback } = await listener()
    const acknowledge = vi.fn()
    mocks.publish.mockRejectedValueOnce(new Error('Synthetic private publish failure'))
    mocks.publish.mockRejectedValueOnce(new Error('Synthetic private retry failure'))
    await deliver(callback, acknowledge)
    expect(mocks.publish).toHaveBeenCalledTimes(2)
    expect(acknowledge).toHaveBeenCalledTimes(5)
    expect(acknowledge).toHaveBeenLastCalledWith(new Error('BAL enrichment join requires retry'), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
    expect(process.exit).not.toHaveBeenCalled()
  })

  it.each(['ECONNRESET', 'EPIPE', 'synthetic-private-code'])(
    'reports an acknowledgement failure for %s without raw error data',
    async (code) => {
      const { callback } = await listener()
      const error = Object.assign(new Error('Synthetic private diagnostic'), { code })
      const acknowledge = vi.fn().mockImplementation(() => {
        throw error
      })
      await deliver(callback, acknowledge)
      session.emit('success')
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.publish).toHaveBeenCalledOnce()
      expect(console.error).toHaveBeenCalledWith('[merger] Acknowledgement failed')
      const diagnostic = JSON.stringify(vi.mocked(console.error).mock.calls)
      expect(diagnostic).not.toContain(error.message)
      expect(diagnostic).not.toContain(content.id)
      expect(diagnostic).not.toContain(code)
      expect(process.exit).not.toHaveBeenCalled()
    },
  )
})
