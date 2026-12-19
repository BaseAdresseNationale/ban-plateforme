import { EventEmitter } from 'node:events'

import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import type { PublishBroker } from '@ban/rabbitmq'

import { createWriterConsumer } from './consumer.js'
import type { Deposit, DepositProgress, withDeposit } from './deposit.js'
import { PermanentWriterError } from './errors.js'
import { publications } from './publications.js'

function fixture() {
  const deposit: Deposit = {
    id: 'retry-fictive',
    fingerprint: 'f'.repeat(64),
    rank: '1',
    postgres_done: false,
    with_ids: null,
    completed: false,
    retry_count: 0,
    disposition: 'ready',
    due_at: null,
  }
  let time = 0
  let failure: string | undefined
  const query = vi.fn(async (_sql: string, values: unknown[]) => {
    if (values.length > 1) {
      deposit.retry_count = values[1] as number
      deposit.disposition = values[2] as Deposit['disposition']
      deposit.due_at = values[3] as Date
    } else deposit.disposition = 'ready'
  })
  const receive = (async (_pool, _message, run) =>
    run({ client: { query }, deposit } as unknown as DepositProgress)) as typeof withDeposit
  const broker = {
    config: {
      publications: Object.fromEntries(
        Object.values(publications).map((name) => [
          name,
          { confirm: true, options: { persistent: true, mandatory: true } },
        ]),
      ),
    },
    publish: vi.fn<PublishBroker['publish']>(async () => {
      const session = Object.assign(new EventEmitter(), { abort() {} })
      setImmediate(() => session.emit(failure ?? 'success'))
      return session
    }),
  }
  const process = vi.fn().mockRejectedValue(new Error('Synthetic technical failure'))
  const wait = vi.fn().mockResolvedValue(undefined)
  const consumer = () =>
    createWriterConsumer({} as Pool, broker, process, { receive, wait, now: () => time })
  const message = { id: deposit.id, rows: [{ commune_insee: '96001' }] }
  return {
    deposit,
    broker,
    process,
    wait,
    consumer,
    message,
    advance: () => {
      time += 30_000
    },
    fail: (event?: string) => {
      failure = event
    },
  }
}

describe('writer application retry budget', () => {
  it('runs the initial attempt and three delayed retries, then quarantines', async () => {
    const test = fixture()
    for (let attempt = 0; attempt < 4; attempt++) {
      const ack = vi.fn()
      // Nouveau consumer à chaque livraison : le budget appartient au journal.
      await test.consumer()(test.message, attempt || undefined, ack)
      expect(ack).toHaveBeenCalledExactlyOnceWith()
      expect(test.broker.publish.mock.calls[attempt]?.[0]).toBe(
        attempt < 3 ? publications.retry : publications.quarantine,
      )
      test.advance()
    }
    expect(test.process).toHaveBeenCalledTimes(4)
    expect(test.deposit.retry_count).toBe(3)
    expect(test.deposit.disposition).toBe('quarantine')
  })
  it('quarantines permanent business errors immediately', async () => {
    const test = fixture()
    test.process.mockRejectedValue(new PermanentWriterError('Synthetic regression refusal'))
    const ack = vi.fn()
    await test.consumer()(test.message, undefined, ack)
    expect(test.deposit.retry_count).toBe(0)
    expect(test.broker.publish).toHaveBeenCalledWith(publications.quarantine, test.message, {
      options: { headers: { 'writer-attempt': 0 } },
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })
  it.each(['return', 'error', 'close'])(
    'retains the original on failed %s transfer',
    async (event) => {
      const test = fixture()
      test.fail(event)
      const ack = vi.fn()
      await test.consumer()(test.message, undefined, ack)
      expect(test.wait).toHaveBeenCalledWith(30_000)
      expect(ack).toHaveBeenCalledWith(expect.any(Error), { strategy: 'nack', requeue: true })
      expect(test.deposit.retry_count).toBe(1)
      test.fail()
      await test.consumer()(test.message, undefined, vi.fn())
      expect(test.process).toHaveBeenCalledOnce()
      expect(test.deposit.retry_count).toBe(1)
    },
  )
  it('does not count old, early or crash redeliveries as new planned attempts', async () => {
    const test = fixture()
    await test.consumer()(test.message, undefined, vi.fn())
    await test.consumer()(test.message, 1, vi.fn())
    await test.consumer()(test.message, undefined, vi.fn())
    expect(test.process).toHaveBeenCalledOnce()
    expect(test.deposit.retry_count).toBe(1)
    test.advance()
    test.process.mockImplementationOnce(async () => {
      throw new Error('Crash after commit')
    })
    await test.consumer()(test.message, 1, vi.fn())
    expect(test.deposit.retry_count).toBe(2)
    expect(test.process).toHaveBeenCalledTimes(2)
  })
  it('retains an exhausted original if quarantine transfer fails', async () => {
    const test = fixture()
    test.deposit.retry_count = 3
    test.fail('return')
    const ack = vi.fn()
    await test.consumer()(test.message, 3, ack)
    expect(test.deposit.disposition).toBe('quarantine')
    expect(ack).toHaveBeenCalledWith(expect.any(Error), { strategy: 'nack', requeue: true })
    test.fail()
    await test.consumer()(test.message, 3, vi.fn())
    expect(test.process).toHaveBeenCalledOnce()
  })
  it('acknowledges a completed receipt without applying or transferring it again', async () => {
    const test = fixture()
    test.deposit.completed = true
    const ack = vi.fn()
    await test.consumer()(test.message, undefined, ack)
    expect(test.process).not.toHaveBeenCalled()
    expect(test.broker.publish).not.toHaveBeenCalled()
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })
})
