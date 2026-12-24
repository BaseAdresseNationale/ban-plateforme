import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Recovery } from 'rascal'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BalMessage, RabbitMqBrokerConfig } from '@ban/rabbitmq'

import { startOldDistrict } from './index.js'
import { publications } from './rabbitmq.config.js'

type Handler = (
  message: unknown,
  content: BalMessage,
  ack: (error?: Error, recovery?: Recovery) => void,
) => Promise<void>

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  on: vi.fn<(event: string, handler: Handler) => void>(),
  find: vi.fn(),
  prepare: vi.fn(),
  publish: vi.fn(),
}))

vi.mock('rascal', () => ({
  default: { BrokerAsPromised: { create: mocks.create } },
}))
vi.mock('@ban-team/gazetteer', () => ({
  createGazetteer: async () => ({ find: mocks.find }),
}))

vi.mock('./gazetteer-config.js', () => ({
  loadGazetteerEnvironment: vi.fn(),
  getGazetteerConfig: () => ({ dbPath: 'synthetic.sqlite', downloadMode: 'never' }),
}))
vi.mock('./gazetteer-setup.js', () => ({ prepareGazetteer: mocks.prepare }))

function publisherEvent(event = 'success') {
  const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
  setImmediate(() => session.emit(event))
  return Promise.resolve(session)
}

const content = { id: 'synthetic-bal', rows: [{ long: '2.5', lat: '48.5', __balRowIndex: 9 }] }
const found = { communeAncienne: { nom: 'Commune fictive', code: '00000' } }

describe('old-district message completion', () => {
  beforeEach(() => {
    mocks.on.mockReset()
    mocks.prepare.mockReset().mockResolvedValue(undefined)
    mocks.find.mockReset().mockResolvedValue(found)
    mocks.publish.mockReset().mockImplementation(() => publisherEvent())
    mocks.create.mockReset().mockImplementation(async (config: RabbitMqBrokerConfig) => ({
      config: { publications: config.vhosts?.['/']?.publications },
      subscribe: async () => ({ on: mocks.on }),
      publish: mocks.publish,
    }))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  async function listener() {
    await startOldDistrict()
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return callback
  }

  it('only connects when explicitly started', async () => {
    vi.resetModules()
    await import('./index.js')
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('waits for the broker confirmation before acknowledging success', async () => {
    const handle = await listener()
    const ack = vi.fn()
    const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
    mocks.publish.mockResolvedValueOnce(session)
    const handling = handle({}, content, ack)

    await vi.waitFor(() => expect(session.listenerCount('success')).toBe(1))
    expect(ack).not.toHaveBeenCalled()
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({ lon: 2.5, lat: 48.5 })
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(
      publications.withOldDistrict,
      {
        ...content,
        rows: [
          {
            ...content.rows[0],
            ban_enrich_old_district_name: 'Commune fictive',
            ban_enrich_old_district_code: '00000',
          },
        ],
      },
      { options: { headers: {} } },
    )

    session.emit('success')
    await handling
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('limits concurrent lookups and preserves the row order and indices', async () => {
    const handle = await listener()
    const complete: Array<() => void> = []
    mocks.find.mockImplementation(
      ({ lon }: { lon: number }) =>
        new Promise((resolve) => {
          complete.push(() => resolve({ communeAncienne: { nom: 'Fictive', code: String(lon) } }))
        }),
    )
    const rows = Array.from({ length: 33 }, (_, index) => ({
      long: String(index),
      lat: '1',
      __balRowIndex: 100 - index,
    }))
    const handling = handle({}, { ...content, rows }, vi.fn())
    expect(mocks.find).toHaveBeenCalledTimes(16)

    for (const resolve of complete.splice(1).reverse()) resolve()
    expect(mocks.find).toHaveBeenCalledTimes(16)
    complete.shift()?.()
    await vi.waitFor(() => expect(mocks.find).toHaveBeenCalledTimes(32))
    for (const resolve of complete.splice(0).reverse()) resolve()
    await vi.waitFor(() => expect(mocks.find).toHaveBeenCalledTimes(33))
    complete.shift()?.()
    await handling

    expect(mocks.publish.mock.calls[0][1].rows).toEqual(
      rows.map((row) => ({
        ...row,
        ban_enrich_old_district_name: 'Fictive',
        ban_enrich_old_district_code: row.long,
      })),
    )
  })

  it('lets broker I/O advance between batches served from cache', async () => {
    const handle = await listener()
    const rows = Array.from({ length: 17 }, () => content.rows[0])
    const handling = handle({}, { ...content, rows }, vi.fn())
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(mocks.find).toHaveBeenCalledTimes(16)
    await handling
    expect(mocks.find).toHaveBeenCalledTimes(17)
  })

  it('publishes rows with absent coordinates without looking them up', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { ...content, rows: [{}] }, ack)
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.publish).toHaveBeenCalledOnce()
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    { long: ' ', lat: '48' },
    { long: '2', lat: '\t' },
    { long: 'Infinity', lat: '48' },
  ])('retains the invalid input %j without publishing an enrichment', async (row) => {
    const handle = await listener()
    const ack = vi.fn()
    const input = { ...content, rows: [row] }

    await handle({}, input, ack)
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(publications.deadLetter, input, {
      options: { headers: { 'old-district-failure': 'lookup' } },
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('waits for in-flight calls and transfers the input if a lookup fails', async () => {
    const handle = await listener()
    const ack = vi.fn()
    let finishLookup: ((value: typeof found) => void) | undefined
    mocks.find.mockRejectedValueOnce('Synthetic non-Error rejection').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLookup = resolve
        }),
    )
    const input = { ...content, rows: [...content.rows, { long: '1', lat: '1' }] }
    const handling = handle({}, input, ack)
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(ack).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
    assert.ok(finishLookup)
    finishLookup(found)
    await handling

    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(publications.deadLetter, input, {
      options: { headers: { 'old-district-failure': 'lookup' } },
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each(['return', 'error'])('retains the input on publication %s', async (event) => {
    const handle = await listener()
    const ack = vi.fn()
    mocks.publish.mockImplementationOnce(() => publisherEvent(event))

    await handle({}, content, ack)

    expect(mocks.publish).toHaveBeenCalledTimes(2)
    expect(mocks.publish).toHaveBeenLastCalledWith(publications.deadLetter, content, {
      options: { headers: { 'old-district-failure': 'publication' } },
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('defers requeueing when the transfer to the failure queue is also unavailable', async () => {
    const handle = await listener()
    const ack = vi.fn()
    mocks.publish
      .mockRejectedValueOnce(new Error('Synthetic publication error'))
      .mockImplementationOnce(() => publisherEvent('return'))

    await handle({}, content, ack)

    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 30_000,
    })
  })
})

it('startup reports missing Gazetteer before importing RabbitMQ or native Gazetteer', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-start-'))
  try {
    const dbPath = path.join(dir, 'absent.sqlite')
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./index.ts', import.meta.url))],
      {
        env: {
          PATH: process.env.PATH,
          CI: 'true',
          NODE_ENV: 'production',
          GAZETTEER_DB_PATH: dbPath,
          GAZETTEER_DOWNLOAD_MODE: 'never',
          GAZETTEER_DOWNLOAD_URL: 'https://example.invalid/reference.sqlite',
          GAZETTEER_DOWNLOAD_TIMEOUT_MS: '1000',
          GAZETTEER_SHA256: '',
        },
        encoding: 'utf8',
        timeout: 10000,
      },
    )
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /fichier Gazetteer est absent/)
    assert.match(result.stderr, /gazetteer:setup/)
    assert.ok(result.stderr.includes(dbPath))
    assert.doesNotMatch(result.stderr, /RABBITMQ_HOST|En écoute|bindings file/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
