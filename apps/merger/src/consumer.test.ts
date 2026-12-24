import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MergerStore, createMerger } from './consumer.js'
import { expectedEnrichers, parseContribution } from './contribution.js'
import { publications, rabbitmqConfig } from './rabbitmq.config.js'

// Seuil réduit uniquement dans ce test pour exercer les frontières sans allouer 128 Mio.
vi.mock('@ban/rabbitmq/pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ban/rabbitmq/pipeline')>()
  return { ...actual, fitsBalMessage: (value: object) => actual.fitsBalMessage(value, 1024) }
})

const input = { id: 'synthetic-bal', rows: [{ __balRowIndex: 0, voie_nom: 'Voie fictive' }] }

function setup() {
  const contribution = parseContribution(input)
  const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
  const broker = {
    config: { publications: rabbitmqConfig.vhosts['/'].publications },
    publish: vi.fn().mockResolvedValue(session),
  }
  const receive = vi.fn<MergerStore['receive']>().mockResolvedValue({ status: 'ready' })
  const renew = vi.fn().mockResolvedValue(undefined)
  const finalize = vi.fn<MergerStore['finalize']>(async (_id, publish) =>
    publish(
      {
        beautifier: contribution,
        'target-key': contribution,
        'old-district': contribution,
        'postal-code': contribution,
        'ban-district-admin': contribution,
      },
      renew,
    ),
  )
  const wait = vi.fn().mockResolvedValue(undefined)
  return {
    ack: vi.fn(),
    broker,
    session,
    receive,
    renew,
    finalize,
    wait,
    consume: createMerger({ receive, finalize }, broker, wait),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('merger consumption', () => {
  it('acknowledges durable partial states and sends nothing before five contributions', async () => {
    const { ack, broker, receive, finalize, consume } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    for (const [index, enricher] of expectedEnrichers.slice(0, -1).entries()) {
      receive.mockResolvedValueOnce({
        status: 'pending',
        missing: expectedEnrichers.slice(index + 1),
      })
      await consume(`bal.enriched.${enricher}`, input, ack)
    }
    expect(ack.mock.calls).toEqual([[], [], [], []])
    expect(broker.publish).not.toHaveBeenCalled()
    expect(finalize).not.toHaveBeenCalled()
  })

  it('acknowledges the fifth contribution after confirmation and durable finalization', async () => {
    const { ack, broker, session, renew, finalize, consume } = setup()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    let persist = () => {}
    const marker = new Promise<void>((resolve) => {
      persist = resolve
    })
    const operation = finalize.getMockImplementation()
    finalize.mockImplementation(async (id, publish) => {
      await operation?.(id, publish)
      await marker
    })
    const processing = consume('bal.enriched.ban-district-admin', input, ack)
    await vi.waitFor(() => expect(broker.publish).toHaveBeenCalledOnce())
    expect(broker.publish).toHaveBeenCalledWith(publications.ready, input, {
      options: { headers: {} },
    })
    expect(renew).toHaveBeenCalledOnce()
    expect(ack).not.toHaveBeenCalled()
    session.emit('success')
    await Promise.resolve()
    expect(ack).not.toHaveBeenCalled()
    persist()
    await processing
    expect(ack.mock.calls).toEqual([[]])
  })

  it.each(['success', 'return'])(
    'quarantines an oversized fusion and handles %s',
    async (event) => {
      const { ack, broker, session, finalize, consume, wait } = setup()
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const enriched = (field: string) =>
        parseContribution({
          id: input.id,
          rows: [{ ...input.rows[0], [field]: 'é'.repeat(280) }],
        })
      const trigger = enriched('ban_enrich_beautified_name')
      const keys = enriched('ban_enrich_ban_target_keys_toponym')
      const source = parseContribution(input)
      const published = vi.fn()
      finalize.mockImplementation(async (_id, publish) => {
        await publish(
          {
            beautifier: trigger,
            'target-key': keys,
            'postal-code': source,
            'old-district': source,
            'ban-district-admin': source,
          },
          async () => {},
        )
        published()
      })
      for (const contribution of [trigger, keys]) {
        expect(Buffer.byteLength(JSON.stringify(contribution))).toBeLessThan(1024)
      }
      const processing = consume('bal.enriched.beautifier', trigger, ack)
      await vi.waitFor(() => expect(broker.publish).toHaveBeenCalledOnce())
      expect(broker.publish.mock.calls[0][0]).toBe(publications.quarantine)
      expect(broker.publish).toHaveBeenCalledWith(publications.quarantine, trigger, {
        options: { headers: { 'merger-failure': 'ready-too-large' } },
      })
      expect(ack).not.toHaveBeenCalled()
      session.emit(event)
      await processing
      expect(published).not.toHaveBeenCalled()
      if (event === 'success') {
        expect(ack).toHaveBeenCalledExactlyOnceWith()
        expect(wait).not.toHaveBeenCalled()
      } else {
        expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
          strategy: 'nack',
          requeue: true,
        })
        expect(wait).toHaveBeenCalledExactlyOnceWith(30_000)
      }
    },
  )

  it.each([
    ['ECONNRESET', 'ECONNRESET'],
    ['EPIPE', 'EPIPE'],
    ['synthetic-private-code', 'UNKNOWN'],
  ])('requeues broker failure %s and logs only an allowlisted code', async (code, expected) => {
    const { ack, broker, wait, consume } = setup()
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = Object.assign(new Error('Synthetic private diagnostic'), { code })
    broker.publish.mockRejectedValueOnce(error)
    await consume('bal.enriched.old-district', input, ack)
    expect(broker.publish).toHaveBeenCalledOnce()
    expect(wait).toHaveBeenCalledExactlyOnceWith(30_000)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
    })
    expect(report).toHaveBeenCalledExactlyOnceWith('[merger] Échec du traitement ou du transfert', {
      code: expected,
    })
    const diagnostic = JSON.stringify(report.mock.calls)
    expect(diagnostic).not.toContain(error.message)
    expect(diagnostic).not.toContain(input.id)
    expect(diagnostic).not.toContain('synthetic-private-code')
  })

  it('requeues the original delivery when the complete publication is unroutable', async () => {
    const { ack, broker, session, wait, consume } = setup()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const processing = consume('bal.enriched.old-district', input, ack)
    await vi.waitFor(() => expect(broker.publish).toHaveBeenCalledOnce())
    session.emit('return')
    await processing
    expect(wait).toHaveBeenCalledExactlyOnceWith(30_000)
    expect(ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
    })
  })

  it('quarantines an invalid contribution and awaits broker confirmation', async () => {
    const { ack, broker, session, receive, consume } = setup()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const processing = consume('bal.enriched.unknown', input, ack)
    await vi.waitFor(() => expect(broker.publish).toHaveBeenCalledOnce())
    expect(broker.publish).toHaveBeenCalledWith(publications.quarantine, input, {
      options: { headers: {} },
    })
    expect(receive).not.toHaveBeenCalled()
    expect(ack).not.toHaveBeenCalled()
    session.emit('success')
    await processing
    expect(ack.mock.calls).toEqual([[]])
  })

  it('acknowledges an identical replay of a published deposit without republishing', async () => {
    const { ack, broker, receive, consume } = setup()
    receive.mockResolvedValueOnce({ status: 'published' })
    await consume('bal.enriched.beautifier', input, ack)
    expect(broker.publish).not.toHaveBeenCalled()
    expect(ack.mock.calls).toEqual([[]])
  })
})
