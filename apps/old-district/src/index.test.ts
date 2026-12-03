import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BalMessage } from '@ban/rabbitmq'

type Handler = (
  message: unknown,
  content: BalMessage,
  ack: (error?: Error) => void,
) => Promise<void>
const mocks = vi.hoisted(() => ({
  on: vi.fn<(event: string, handler: Handler) => void>(),
  find: vi.fn(),
  validate: vi.fn(),
  publish: vi.fn(),
}))
vi.mock('rascal', () => ({
  default: {
    BrokerAsPromised: {
      create: async () => ({ subscribe: async () => ({ on: mocks.on }), publish: mocks.publish }),
    },
  },
}))
vi.mock('@ban-team/gazetteer', () => ({
  createGazetteer: async () => ({ find: mocks.find }),
}))
vi.mock('./gazetteer-config.js', () => ({
  loadGazetteerEnvironment: vi.fn(),
  getGazetteerConfig: () => ({ dbPath: 'synthetic.sqlite', downloadMode: 'never' }),
}))
vi.mock('./gazetteer-data.js', () => ({ validateGazetteer: mocks.validate }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balToOldDistrict: 'input' },
  publications: { withOldDistrict: 'output' },
}))

describe('old-district message completion', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.on.mockReset()
    mocks.validate.mockReset().mockResolvedValue(undefined)
    mocks.find
      .mockReset()
      .mockResolvedValue({ communeAncienne: { nom: 'Commune fictive', code: '00000' } })
    mocks.publish.mockReset().mockResolvedValue(undefined)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
  })
  afterEach(() => vi.restoreAllMocks())

  async function listener() {
    await import('./index.js')
    const callback = mocks.on.mock.calls.find(([event]) => event === 'message')?.[1]
    assert.ok(callback)
    return callback
  }
  const content = { id: 'synthetic-bal', rows: [{ long: '2.5', lat: '48.5' }] }

  it('publishes the enrichment before acknowledging success', async () => {
    const handle = await listener()
    const ack = vi.fn()
    let finishPublication: (() => void) | undefined
    mocks.publish.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPublication = resolve
        }),
    )
    const handling = handle({}, content, ack)
    await vi.waitFor(() => expect(mocks.publish).toHaveBeenCalledOnce())
    expect(ack).not.toHaveBeenCalled()
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith({ lon: 2.5, lat: 48.5 })
    expect(JSON.parse(mocks.publish.mock.calls[0][1])).toEqual({
      ...content,
      rows: [
        {
          ...content.rows[0],
          ban_enrich_old_district_name: 'Commune fictive',
          ban_enrich_old_district_code: '00000',
        },
      ],
    })
    assert.ok(finishPublication)
    finishPublication()
    await handling
    expect(ack).toHaveBeenCalledExactlyOnceWith()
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
  ])(
    'reports invalid coordinates %j without publication or an unhandled rejection',
    async (row) => {
      const handle = await listener()
      const ack = vi.fn()
      await expect(handle({}, { ...content, rows: [row] }, ack)).resolves.toBeUndefined()
      expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(TypeError))
      expect(mocks.find).not.toHaveBeenCalled()
      expect(mocks.publish).not.toHaveBeenCalled()
      expect(process.exit).not.toHaveBeenCalled()
    },
  )

  it.each(['find', 'publish'] as const)(
    'reports a %s rejection exactly once',
    async (operation) => {
      const handle = await listener()
      const error = new Error('Synthetic processing failure')
      mocks[operation].mockRejectedValueOnce(error)
      const ack = vi.fn()
      await expect(handle({}, content, ack)).resolves.toBeUndefined()
      expect(ack).toHaveBeenCalledExactlyOnceWith(error)
      if (operation === 'find') expect(mocks.publish).not.toHaveBeenCalled()
      expect(console.error).not.toHaveBeenCalled()
    },
  )

  it('normalizes a non-Error rejection before reporting failure', async () => {
    const handle = await listener()
    mocks.find.mockRejectedValueOnce('Synthetic non-Error rejection')
    const ack = vi.fn()
    await expect(handle({}, content, ack)).resolves.toBeUndefined()
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
    expect(ack.mock.calls[0][0].message).toBe('Old-district processing failed')
    expect(mocks.publish).not.toHaveBeenCalled()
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
