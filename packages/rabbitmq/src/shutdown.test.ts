import { expect, it, vi } from 'vitest'

import { shutdownFailedBroker } from './shutdown.js'

it('closes the failed partial Rascal broker without requiring runtime initialization', async () => {
  const key = Symbol('broker'),
    shutdown = vi.fn().mockResolvedValue(undefined)
  await shutdownFailedBroker({ broker: key, [key]: { shutdown } })
  expect(shutdown).toHaveBeenCalledOnce()
  await shutdownFailedBroker(new Error('synthetic failure before initialization'))
  expect(shutdown).toHaveBeenCalledOnce()
})
