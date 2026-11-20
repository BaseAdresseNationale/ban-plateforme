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
    const completed = vi.fn()
    const task = publishConfirmed(test.broker, 'test', {}, { attempt: 2 }).then(completed)
    await Promise.resolve()
    expect(test.broker.publish).toHaveBeenCalledWith(
      'test',
      {},
      { options: { headers: { attempt: 2 } } },
    )
    expect(completed).not.toHaveBeenCalled()
    test.session.emit('success')
    await task
    expect(completed).toHaveBeenCalledOnce()
    test.session.emit('error', new Error('late error'))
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
      test.session.emit('success')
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

const config = {
  publications: { test: { confirm: true, options: { mandatory: true, persistent: true } } },
}
const createSession = () => Object.assign(new EventEmitter(), { abort: vi.fn() })
describe('confirmed and routed publication', () => {
  it('requires all publication guarantees before sending', async () => {
    const publish = vi.fn()
    await expect(publishConfirmed({ config: {}, publish }, 'test', {})).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
  })
  it('waits for success and rejects returns, errors, close and timeout', async () => {
    for (const event of ['success', 'return', 'error', 'close', 'timeout']) {
      const session = createSession()
      const pending = publishConfirmed({ config, publish: async () => session }, 'test', {}, {}, 10)
      if (event !== 'timeout') setImmediate(() => session.emit(event))
      if (event === 'success') await expect(pending).resolves.toBeUndefined()
      else await expect(pending).rejects.toThrow()
      if (event === 'timeout') expect(session.abort).toHaveBeenCalledOnce()
    }
  })
  it('does not accept a routed success followed immediately by a return', async () => {
    const session = createSession()
    const pending = publishConfirmed({ config, publish: async () => session }, 'test', {})
    setImmediate(() => {
      session.emit('success')
      session.emit('return')
    })
    await expect(pending).rejects.toThrow()
  })
})
