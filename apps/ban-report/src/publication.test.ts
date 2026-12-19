import { EventEmitter } from 'node:events'

import { expect, it } from 'vitest'

import { publishConfirmed } from '@ban/rabbitmq/report'

it('waits for confirmation and treats mandatory returns as failures', async () => {
  for (const outcome of ['success', 'return', 'error']) {
    const session = Object.assign(new EventEmitter(), { abort() {} })
    const broker = {
      config: {
        publications: {
          fictional: { confirm: true, options: { mandatory: true, persistent: true } },
        },
      },
      publish: async () => {
        setImmediate(() => session.emit(outcome, new Error('simulated')))
        return session
      },
    }
    const operation = publishConfirmed(broker, 'fictional', {})
    if (outcome === 'success') await expect(operation).resolves.toBeUndefined()
    else await expect(operation).rejects.toThrow()
  }
})
