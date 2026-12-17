import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(),
  subscribe: vi.fn(),
  on: vi.fn(),
  create: vi.fn(),
}))

vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.create } } }))
vi.mock('./rabbitmq.config.js', () => ({
  rabbitmqConfig: {},
  subscriptions: { balUploaded: 'balUploaded' },
  publications: { balParsed: 'balParsed' },
}))

async function listener() {
  await import('./index.js')
  return mocks.on.mock.calls[0][1] as (
    message: unknown,
    content: unknown,
    ack: (error?: Error) => void,
  ) => Promise<void>
}

describe('BAL upload consumer', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    mocks.create.mockResolvedValue({ publish: mocks.publish, subscribe: mocks.subscribe })
    mocks.subscribe.mockResolvedValue({ on: mocks.on })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('publishes the unchanged message contract before acknowledging BAL 1.4', async () => {
    const handle = await listener()
    const ack = vi.fn()
    await handle({}, { id: 'import-fictif', payload: 'voie_nom;numero\nVoie fictive;0' }, ack)
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith('balParsed', {
      id: 'import-fictif',
      rows: [{ __balRowIndex: 0, voie_nom: 'Voie fictive', numero: '0' }],
    })
    expect(mocks.publish.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0])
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
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith('balParsed', {
      id: 'import-fictif',
      rows: [
        expect.objectContaining({ __balRowIndex: 0, voie_nom: 'Lieu fictif', numero: '99999' }),
      ],
    })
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
      expect(mocks.publish).toHaveBeenCalledExactlyOnceWith('balParsed', {
        id: 'import-fictif',
        rows: [{ __balRowIndex: 0, toponyme: 'Voie fictive', voie_nom: 'Voie fictive', numero }],
      })
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    },
  )

  it('NACKs a publication failure', async () => {
    const handle = await listener()
    const ack = vi.fn()
    const failure = new Error('Publication indisponible')
    mocks.publish.mockRejectedValueOnce(failure)
    await handle({}, { id: 'import-fictif', payload: 'voie_nom;numero\nVoie fictive;0' }, ack)
    expect(ack).toHaveBeenCalledExactlyOnceWith(failure)
  })
})
