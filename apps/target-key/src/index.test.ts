import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { BalMessage } from '@ban/rabbitmq'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  subscribe: vi.fn(),
  on: vi.fn(),
  create: vi.fn(),
}))

vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.create } } }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balToTargetKey: 'balToTargetKey' },
  publications: { withTargetKey: 'withTargetKey' },
}))

async function enrich(row: BalMessage['rows'][number]) {
  await import('./index.js')
  const handle = mocks.on.mock.calls[0][1] as (
    message: unknown,
    content: BalMessage,
    ack: () => void,
  ) => Promise<void>
  const ack = vi.fn()
  await handle({}, { id: 'import-fictif', rows: [row] }, ack)
  expect(mocks.publish).toHaveBeenCalledOnce()
  expect(mocks.publish.mock.calls[0][0]).toBe('withTargetKey')
  expect(mocks.publish.mock.calls[0][2]).toEqual({ options: { contentType: 'application/json' } })
  expect(mocks.publish.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
  expect(ack).toHaveBeenCalledExactlyOnceWith()
  return JSON.parse(mocks.publish.mock.calls[0][1]) as BalMessage
}

const row = { commune_insee: '96001', id_voie: '0123', numero: '12', voie_nom: 'Voie fictive' }

describe('target-key BAL consumer', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mocks.create.mockResolvedValue({ publish: mocks.publish, subscribe: mocks.subscribe })
    mocks.subscribe.mockResolvedValue({ on: mocks.on })
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('omits unavailable legacy keys for a BAL without id_voie or cle_interop', async () => {
    const result = await enrich({ ...row, id_voie: undefined })
    expect(result.rows[0]).not.toHaveProperty('ban_enrich_deprecated_cle_interop')
    expect(result.rows[0].ban_enrich_ban_target_keys_toponym).toEqual(['96001~VOIE-FICTIVE'])
  })

  it('keeps a supplied legacy key instead of synthesizing undefined', async () => {
    const result = await enrich({ ...row, id_voie: undefined, cle_interop: 'cle-fournie' })
    expect(result.rows[0].ban_enrich_deprecated_cle_interop).toBe('cle-fournie')
  })

  it('preserves a complete BAL 1.4 legacy key and normalized suffix', async () => {
    const result = await enrich({ ...row, suffixe: 'bis', cle_interop: 'autre-cle-presente' })
    expect(result.id).toBe('import-fictif')
    expect(result.rows[0]).toMatchObject({
      ...row,
      ban_enrich_deprecated_cle_interop: '96001_0123_12.BIS',
      ban_enrich_ban_target_keys_address: ['96001~VOIE-FICTIVE~12.BIS'],
      ban_enrich_ban_target_keys_toponym: ['96001~VOIE-FICTIVE'],
      ban_enrich_ban_target_keys_district: ['96001'],
    })
  })
})
