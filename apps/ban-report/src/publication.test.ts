import { EventEmitter } from 'node:events'

import type { BrokerAsPromised } from 'rascal'
import { expect, it } from 'vitest'

import { publishConfirmed } from './publication.js'

it('waits for confirmation and treats mandatory returns as failures', async () => {
  for (const outcome of ['success', 'return', 'error']) {
    const session = new EventEmitter()
    const broker = {
      publish: async () => {
        setImmediate(() => session.emit(outcome, new Error('simulated')))
        return session
      },
    } as unknown as Pick<BrokerAsPromised, 'publish'>
    const operation = publishConfirmed(broker, 'fictional', {})
    if (outcome === 'success') await expect(operation).resolves.toBeUndefined()
    else await expect(operation).rejects.toThrow()
  }
})
