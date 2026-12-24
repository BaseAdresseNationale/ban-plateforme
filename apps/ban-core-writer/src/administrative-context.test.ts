import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'

import { administrativeFixture as incoming } from './administrative-context.fixture.js'
import {
  AdministrativeCodeChanged,
  administrativePublications,
  createAdministrativeProjectionConsumer,
  storeAdministrativeContext,
} from './administrative-context.js'

function broker() {
  return {
    config: {
      publications: Object.fromEntries(
        Object.values(administrativePublications).map((name) => [
          name,
          { confirm: true, options: { persistent: true, mandatory: true } },
        ]),
      ),
    },
    publish: vi.fn<ConfirmedPublishBroker['publish']>(async () => {
      const session = Object.assign(new EventEmitter(), { abort() {} })
      setImmediate(() => session.emit('success'))
      return session
    }),
  }
}
function collection(current = incoming) {
  return { updateOne: vi.fn().mockResolvedValue({}), findOne: vi.fn().mockResolvedValue(current) }
}

describe('administrative source projection', () => {
  it('updates only a lower revision using the unique district identifier', async () => {
    const db = collection()
    expect(await storeAdministrativeContext(db, incoming)).toEqual(incoming)
    expect(db.updateOne).toHaveBeenCalledWith(
      { _id: incoming.districtId, revision: { $lt: 1 } },
      { $set: { ...incoming, lookupRefresh: { dueAt: expect.any(Date), attempts: 0 } } },
      { upsert: true },
    )
  })

  it('accepts a concurrent newer revision and never returns the obsolete incoming context', async () => {
    const current = { ...incoming, revision: 2, contentHash: 'b'.repeat(64) }
    const db = collection(current)
    db.updateOne.mockRejectedValue({ code: 11000 })
    expect(await storeAdministrativeContext(db, incoming)).toEqual(current)
  })

  it('rejects a conflicting same revision and database errors', async () => {
    await expect(
      storeAdministrativeContext(
        collection({ ...incoming, contentHash: 'c'.repeat(64) }),
        incoming,
      ),
    ).rejects.toThrow('revision conflict')
    const db = collection()
    db.updateOne.mockRejectedValue(new Error('Synthetic unavailable Mongo'))
    await expect(storeAdministrativeContext(db, incoming)).rejects.toThrow('unavailable Mongo')
  })

  it('replays the callback after a previous callback failed even when the revision is stored', async () => {
    const db = collection()
    db.updateOne.mockRejectedValue({ code: 11000 })
    const publication = broker()
    const callback = vi
      .fn()
      .mockRejectedValueOnce(new Error('Synthetic publication failure'))
      .mockResolvedValueOnce(undefined)
    const ack = vi.fn()
    const consume = createAdministrativeProjectionConsumer(db, publication, callback)
    await consume(incoming, 0, ack)
    expect(publication.publish.mock.calls[0][0]).toBe(administrativePublications.retry)
    await consume(incoming, 1, ack)
    expect(callback).toHaveBeenCalledTimes(2)
    expect(callback).toHaveBeenLastCalledWith(incoming)
    expect(ack).toHaveBeenCalledTimes(2)
  })

  it('does not acknowledge until storage and callback have succeeded', async () => {
    const db = collection()
    let complete: () => void = () => {}
    const callback = () =>
      new Promise<void>((resolve) => {
        complete = resolve
      })
    const ack = vi.fn()
    const pending = createAdministrativeProjectionConsumer(db, broker(), callback)(incoming, 0, ack)
    await new Promise((resolve) => setImmediate(resolve))
    expect(ack).not.toHaveBeenCalled()
    complete()
    await pending
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('requires a new BAL after a COG change without retrying incompatible source rows', async () => {
    const publication = broker()
    const ack = vi.fn()
    const refresh = vi.fn().mockRejectedValue(new AdministrativeCodeChanged())
    await createAdministrativeProjectionConsumer(collection(), publication, refresh)(
      incoming,
      0,
      ack,
    )
    expect(publication.publish).toHaveBeenCalledWith(
      administrativePublications.failed,
      { reason: 'new-bal-required', original: incoming },
      expect.anything(),
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('quarantines malformed updates and keeps the original retryable if quarantine fails', async () => {
    const db = collection()
    const publication = broker()
    publication.publish.mockRejectedValue(new Error('Synthetic unavailable broker'))
    const ack = vi.fn()
    await createAdministrativeProjectionConsumer(db, publication)({}, 0, ack)
    expect(db.updateOne).not.toHaveBeenCalled()
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
})
