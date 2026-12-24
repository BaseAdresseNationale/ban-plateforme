import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import type { Registry } from './consumer.js'
import { createConsumer } from './consumer.js'
import { publications } from './rabbitmq.config.js'

// Seuil réduit uniquement dans ce test pour exercer les frontières sans allouer 128 Mio.
vi.mock('@ban/rabbitmq/pipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ban/rabbitmq/pipeline')>()
  return { ...actual, fitsBalMessage: (value: object) => actual.fitsBalMessage(value, 1024 * 1024) }
})

const content = {
  id: 'synthetic-consumer',
  rows: [
    {
      __balRowIndex: 0,
      commune_insee: '96001',
      voie_nom: 'Voie fictive',
      numero: '12',
      cle_interop: '96002_a001_00012_bis_a',
    },
  ],
}

const fixture = () => {
  const sessions: EventEmitter[] = []
  const broker = {
    config: {
      publications: Object.fromEntries(
        Object.values(publications).map((name) => [
          name,
          {
            confirm: true,
            options: { mandatory: true, persistent: true },
          },
        ]),
      ),
    },
    publish: vi.fn(
      async (
        _name: string,
        _content: unknown,
        _options?: { options: { headers: Record<string, unknown> } },
      ) => {
        const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
        sessions.push(session)
        return session
      },
    ),
  }
  const registry: Registry = {
    async resolve(input, select) {
      return select({ [input.rowKeys[0]]: 'abc123' })
    },
  }
  const ack = vi.fn()
  const report = vi.fn()
  return { broker, registry, sessions, ack, report }
}
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 20 && !condition(); i++) await Promise.resolve()
  expect(condition()).toBe(true)
}

describe('real target-key consumer contract', () => {
  it('publishes the registry result before acknowledging', async () => {
    const test = fixture()
    const task = createConsumer(test.registry, test.broker)(content, 0, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.ack).not.toHaveBeenCalled()
    expect(test.broker.publish.mock.calls[0][0]).toBe(publications.withTargetKey)
    const payload = test.broker.publish.mock.calls[0][1]
    expect(payload).toMatchObject({
      rows: [
        {
          cle_interop: '96002_a001_00012_bis_a',
          ban_enrich_retained_cle_interop: '96002_a001_00012_bis_a',
          ban_enrich_legacy_deprecated_id_address: '96002_a001_00012_bis_a',
        },
      ],
    })
    expect(payload).not.toHaveProperty('rows.0.ban_enrich_deprecated_cle_interop')
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('retries a transient error through a confirmed retry publication', async () => {
    const test = fixture()
    test.registry.resolve = async () => {
      throw new Error('private fixture detail')
    }
    const task = createConsumer(test.registry, test.broker, test.report)(content, 1, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0][0]).toBe(publications.retry)
    expect(test.broker.publish.mock.calls[0][2]).toEqual({
      options: { headers: { 'target-key-attempts': 2 } },
    })
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
    expect(test.report).toHaveBeenCalledWith('retry-confirmed')
  })

  it('quarantines invalid input without publishing a success or logging its body', async () => {
    const test = fixture()
    const task = createConsumer(test.registry, test.broker, test.report)({}, 0, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0][0]).toBe(publications.failed)
    test.sessions[0].emit('success')
    await task
    expect(test.report).toHaveBeenCalledExactlyOnceWith('quarantine-confirmed')
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('reports the exceeded limit and quarantines the complete original before acknowledgement', async () => {
    const test = fixture()
    const resolve = vi.spyOn(test.registry, 'resolve')
    const original = { id: 'too-many', rows: Array(100_001).fill(null) }
    const task = createConsumer(test.registry, test.broker, test.report)(
      Buffer.from(JSON.stringify(original)),
      0,
      test.ack,
    )
    await until(() => test.sessions.length === 1)
    expect(resolve).not.toHaveBeenCalled()
    expect(test.broker.publish.mock.calls[0][0]).toBe(publications.failed)
    expect(test.broker.publish.mock.calls[0][1]).toEqual({
      reason: 'invalid-or-unavailable-input',
      original,
    })
    expect(test.ack).not.toHaveBeenCalled()
    test.sessions[0].emit('success')
    await task
    expect(test.report.mock.calls).toEqual([['limit-rows'], ['quarantine-confirmed']])
    expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  })

  it.each(['success', 'return'])(
    'sends the exact raw body when escaping overflows and handles %s',
    async (event) => {
      const test = fixture()
      const original = Buffer.alloc(200_000, 0)
      const task = createConsumer(test.registry, test.broker, test.report)(original, 0, test.ack)
      await until(() => test.sessions.length === 1)
      const [route, body, options] = test.broker.publish.mock.calls[0]
      expect(route).toBe(publications.failed)
      expect(body === original).toBe(true)
      expect(options?.options.headers).toEqual({
        'target-key-failure': 'invalid-or-unavailable-input',
      })
      expect(test.ack).not.toHaveBeenCalled()
      test.sessions[0].emit(event)
      await task
      if (event === 'success') expect(test.ack).toHaveBeenCalledExactlyOnceWith()
      else
        expect(test.ack).toHaveBeenCalledExactlyOnceWith(expect.any(Error), {
          strategy: 'nack',
          requeue: true,
          defer: 5_000,
        })
    },
  )

  it('retains the original for requeue if even the retry publication fails', async () => {
    const test = fixture()
    test.registry.resolve = async () => {
      throw new Error('fixture database unavailable')
    }
    const task = createConsumer(test.registry, test.broker)(content, 0, test.ack)
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('return')
    await task
    expect(test.ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5_000,
    })
    expect(test.ack).not.toHaveBeenCalledWith()
  })

  it('quarantines after three attempts rather than retrying without bound', async () => {
    const test = fixture()
    test.registry.resolve = async () => {
      throw new Error('fixture database unavailable')
    }
    const task = createConsumer(test.registry, test.broker)(content, 3, test.ack)
    await until(() => test.sessions.length === 1)
    expect(test.broker.publish.mock.calls[0][0]).toBe(publications.failed)
    test.sessions[0].emit('success')
    await task
  })

  it('does not republish when the acknowledgement callback throws', async () => {
    const test = fixture()
    test.ack.mockImplementation(() => {
      throw new Error('synthetic ACK failure')
    })
    const task = createConsumer(test.registry, test.broker)(content, 0, test.ack)
    const assertion = expect(task).rejects.toThrow('synthetic ACK failure')
    await until(() => test.sessions.length === 1)
    test.sessions[0].emit('success')
    await assertion
    expect(test.broker.publish).toHaveBeenCalledOnce()
  })
})

it('quarantines incoherent district identities before publishing any enriched success', async () => {
  const test = fixture()
  const source = {
    ...content.rows[0],
    id_ban_commune: '00000000-0000-4000-8000-000000000001',
    id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
    id_ban_adresse: '00000000-0000-4000-8000-000000000003',
  }
  const task = createConsumer(test.registry, test.broker, test.report)(
    {
      ...content,
      rows: [
        source,
        { ...source, __balRowIndex: 1, id_ban_commune: '00000000-0000-4000-8000-000000000004' },
      ],
    },
    0,
    test.ack,
  )
  await until(() => test.sessions.length === 1)
  expect(test.broker.publish.mock.calls[0][0]).toBe(publications.failed)
  expect(test.ack).not.toHaveBeenCalled()
  test.sessions[0].emit('success')
  await task
  expect(test.ack).toHaveBeenCalledExactlyOnceWith()
  expect(test.report).toHaveBeenCalledExactlyOnceWith('quarantine-confirmed')
})
