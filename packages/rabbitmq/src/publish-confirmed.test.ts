import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { PublicationFailed, publishConfirmed } from './publish-confirmed.js'

const fixture = () => {
  const session = Object.assign(new EventEmitter(), { abort: vi.fn() })
  const broker = {
    config: {
      publications: { test: { confirm: true, options: { persistent: true, mandatory: true } } },
    },
    publish: vi.fn(async () => session),
  }
  return { broker, session }
}

describe('confirmed and routed publication', () => {
  it('waits for success and sends headers', async () => {
    const test = fixture()
    const task = publishConfirmed(test.broker, 'test', {}, { attempt: 2 })
    await Promise.resolve()
    expect(test.broker.publish).toHaveBeenCalledWith(
      'test',
      {},
      { options: { headers: { attempt: 2 } } },
    )
    test.session.emit('success')
    await task
    expect(test.session.listenerCount('success')).toBe(0)
  })

  it.each(['return', 'error', 'close'])(
    'rejects %s without exposing broker details',
    async (event) => {
      const test = fixture()
      const task = publishConfirmed(test.broker, 'test', {})
      const assertion = expect(task).rejects.toBeInstanceOf(PublicationFailed)
      await Promise.resolve()
      test.session.emit(event, new Error('private details'))
      await assertion
      test.session.emit('error', new Error('late error'))
    },
  )

  it('handles a return in the same tick as success as a failure', async () => {
    const test = fixture()
    const task = publishConfirmed(test.broker, 'test', {})
    const assertion = expect(task).rejects.toBeInstanceOf(PublicationFailed)
    await Promise.resolve()
    test.session.emit('success')
    test.session.emit('return')
    await assertion
  })

  it('aborts an unconfirmed session after the deadline', async () => {
    vi.useFakeTimers()
    try {
      const test = fixture()
      const task = publishConfirmed(test.broker, 'test', {}, {}, 20)
      const assertion = expect(task).rejects.toBeInstanceOf(PublicationFailed)
      await vi.advanceTimersByTimeAsync(21)
      await assertion
      expect(test.session.abort).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses publications without the required broker guarantees', async () => {
    const test = fixture()
    test.broker.config.publications.test.confirm = false
    await expect(publishConfirmed(test.broker, 'test', {})).rejects.toBeInstanceOf(
      PublicationFailed,
    )
    expect(test.broker.publish).not.toHaveBeenCalled()
  })
})
