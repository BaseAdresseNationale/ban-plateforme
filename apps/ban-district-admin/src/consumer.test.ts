import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import type { ConfirmedPublishBroker } from '@ban/rabbitmq/pipeline'

import { createAdministrativeConsumer } from './consumer.js'
import { publications } from './rabbitmq.config.js'
import { administrativeBal, administrativeState } from './test-support.js'

function broker() {
  const config = {
    publications: Object.fromEntries(
      Object.values(publications).map((name) => [
        name,
        { confirm: true, options: { persistent: true, mandatory: true } },
      ]),
    ),
  }
  const publish = vi.fn<ConfirmedPublishBroker['publish']>(async () => {
    const session = Object.assign(new EventEmitter(), { abort() {} })
    setImmediate(() => session.emit('success'))
    return session
  })
  return { config, publish }
}

describe('administrative enrichment acknowledgement', () => {
  it('waits for the broker confirmation before acknowledging successful enrichment', async () => {
    const publication = broker()
    let confirm: () => void = () => {}
    publication.publish.mockImplementation(async () => {
      const session = Object.assign(new EventEmitter(), { abort() {} })
      confirm = () => {
        session.emit('success')
      }
      return session
    })
    const ack = vi.fn()
    const pending = createAdministrativeConsumer(
      { read: vi.fn().mockResolvedValue(administrativeState) },
      publication,
    )(administrativeBal, undefined, ack)
    await new Promise((resolve) => setImmediate(resolve))
    expect(ack).not.toHaveBeenCalled()
    confirm()
    await pending
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('quarantines missing required context without reporting an enrichment', async () => {
    const publication = broker()
    const ack = vi.fn()
    await createAdministrativeConsumer({ read: vi.fn().mockResolvedValue(undefined) }, publication)(
      administrativeBal,
      undefined,
      ack,
    )
    expect(publication.publish).toHaveBeenCalledWith(
      publications.failed,
      expect.objectContaining({ reason: 'context-missing-or-stale' }),
      expect.anything(),
    )
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('retries technical failures then quarantines exhaustion without exposing diagnostics', async () => {
    for (const attempts of [0, 3]) {
      const publication = broker()
      const ack = vi.fn()
      await createAdministrativeConsumer(
        { read: vi.fn().mockRejectedValue(new Error('private SQL')) },
        publication,
      )(administrativeBal, attempts, ack)
      expect(publication.publish.mock.calls[0][0]).toBe(
        attempts === 0 ? publications.retry : publications.failed,
      )
      expect(JSON.stringify(publication.publish.mock.calls)).not.toContain('private SQL')
      expect(ack).toHaveBeenCalledExactlyOnceWith()
    }
  })

  it('does not acknowledge a rejected read without first confirming a retry', async () => {
    const publication = broker()
    const ack = vi.fn()
    await createAdministrativeConsumer({ read: vi.fn().mockRejectedValue(undefined) }, publication)(
      administrativeBal,
      0,
      ack,
    )
    expect(publication.publish).toHaveBeenCalledWith(publications.retry, administrativeBal, {
      options: { headers: { 'administrative-attempts': 1 } },
    })
    expect(ack).toHaveBeenCalledExactlyOnceWith()
  })

  it('keeps the original retryable when both output and retry publication fail', async () => {
    const publication = broker()
    publication.publish.mockRejectedValue(new Error('Synthetic broker failure'))
    const ack = vi.fn()
    await createAdministrativeConsumer(
      { read: vi.fn().mockResolvedValue(administrativeState) },
      publication,
    )(administrativeBal, undefined, ack)
    expect(ack).toHaveBeenCalledWith(expect.any(Error), {
      strategy: 'nack',
      requeue: true,
      defer: 5000,
    })
  })
})
