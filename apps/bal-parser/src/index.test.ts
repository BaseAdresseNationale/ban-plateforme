import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { publications, rabbitmqConfig, subscriptions } from './rabbitmq.config.js'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  subscribe: vi.fn(),
  on: vi.fn(),
  create: vi.fn(),
}))

vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.create } } }))

const bal14 = { id: 'import-fictif', payload: 'voie_nom;numero\nVoie fictive;0' }

const createSession = () => Object.assign(new EventEmitter(), { abort: vi.fn() })

const expectedMessage = (rows: unknown[]) => [
  publications.dispatchEnrichments,
  { id: bal14.id, rows },
  { options: { headers: {} } },
]

async function listener() {
  await import('./index.js')
  const subscription = mocks.subscribe.mock.calls.findIndex(
    ([name]) => name === subscriptions.balUploaded,
  )
  expect(subscription).toBeGreaterThanOrEqual(0)
  return mocks.on.mock.calls[subscription][1] as (
    message: unknown,
    content: unknown,
    ack: (error?: Error) => void,
  ) => Promise<void>
}

describe('BAL upload consumer', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mocks.create.mockResolvedValue({
      config: { publications: rabbitmqConfig.vhosts['/'].publications },
      publish: mocks.publish,
      subscribe: mocks.subscribe,
    })
    mocks.subscribe.mockResolvedValue({ on: mocks.on })
    mocks.publish.mockImplementation(async () => {
      const session = createSession()
      setImmediate(() => session.emit('success'))
      return session
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('publishes the unchanged message contract before acknowledging BAL 1.4', async () => {
    const handle = await listener()
    const ack = vi.fn()
    const session = createSession()
    mocks.publish.mockResolvedValueOnce(session)
    const processing = handle({}, bal14, ack)
    await vi.waitFor(() => expect(session.listenerCount('success')).toBe(1))
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(
      ...expectedMessage([{ __balRowIndex: 0, voie_nom: 'Voie fictive', numero: '0' }]),
    )
    expect(ack).not.toHaveBeenCalled()
    session.emit('success')
    await processing
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([null, {}, { id: 'import-fictif', payload: '' }])(
    'rejects malformed envelopes without publication',
    async (content) => {
      const handle = await listener()
      const ack = vi.fn()
      await handle({}, content, ack)
      expect(mocks.publish).not.toHaveBeenCalled()
      expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
    },
  )

  it('publishes BAL 1.5 through the same envelope as BAL 1.4', async () => {
    const handle = await listener()
    const ack = vi.fn()
    const payload =
      'id_ban_commune;id_ban_toponyme;toponyme;numero\n' +
      '00000000-0000-4000-8000-000000000001;00000000-0000-4000-8000-000000000002;Lieu fictif;99999'
    await handle({}, { id: 'import-fictif', payload, filename: 'bal.csv' }, ack)
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(
      ...expectedMessage([
        expect.objectContaining({ __balRowIndex: 0, voie_nom: 'Lieu fictif', numero: '99999' }),
      ]),
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    'toponyme;numero\nVoie fictive;100000',
    'id_ban_commune;id_ban_toponyme;toponyme;numero\n' +
      '00000000-0000-4000-8000-000000000001;00000000-0000-4000-8000-000000000002;;99999',
  ])('does not publish an invalid BAL 1.5', async (payload) => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { id: 'import-fictif', payload }, ack)
    expect(mocks.publish).not.toHaveBeenCalled()
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
  })

  it.each(['', '0', '12', '99999'])(
    'publishes a BAL 1.5 without IDs and preserves number %s for the writer',
    async (numero) => {
      const handle = await listener()
      const ack = vi.fn()
      await handle(
        {},
        { id: 'import-fictif', payload: `toponyme;numero\nVoie fictive;${numero}` },
        ack,
      )
      expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(
        ...expectedMessage([
          { __balRowIndex: 0, toponyme: 'Voie fictive', voie_nom: 'Voie fictive', numero },
        ]),
      )
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    },
  )

  it('requeues when the publication session cannot be opened', async () => {
    const handle = await listener()
    const ack = vi.fn()
    mocks.publish.mockRejectedValueOnce(new Error('Publication indisponible'))
    await handle({}, bal14, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 30_000,
    })
  })

  it('requeues a returned publication and sends the same message on redelivery', async () => {
    const handle = await listener()
    const ack = vi.fn()
    const session = createSession()
    mocks.publish.mockResolvedValueOnce(session)

    const processing = handle({}, bal14, ack)
    await vi.waitFor(() => expect(session.listenerCount('return')).toBe(1))
    session.emit('return')
    await processing
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 30_000,
    })

    const redeliveryAck = vi.fn()
    await handle({}, bal14, redeliveryAck)
    expect(mocks.publish.mock.calls[1]).toEqual(mocks.publish.mock.calls[0])
    expect(redeliveryAck).toHaveBeenCalledExactlyOnceWith()
  })

  it('aborts and requeues after the confirmation timeout', async () => {
    vi.useFakeTimers()
    const handle = await listener()
    const ack = vi.fn()
    const session = createSession()
    mocks.publish.mockResolvedValueOnce(session)

    const processing = handle({}, bal14, ack)
    await vi.waitFor(() => expect(session.listenerCount('success')).toBe(1))
    expect(ack).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(15_000)
    await processing
    expect(session.abort).toHaveBeenCalledExactlyOnceWith()
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 30_000,
    })
  })
})
