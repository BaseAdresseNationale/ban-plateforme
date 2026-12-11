import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { publishConfirmed } from './publish-confirmed.js'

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
