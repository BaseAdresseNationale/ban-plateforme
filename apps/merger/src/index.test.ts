import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ client: vi.fn(), broker: vi.fn() }))
vi.mock('mongodb', () => ({ MongoClient: mocks.client }))
vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.broker } } }))

it('loads the service without opening MongoDB or RabbitMQ', async () => {
  const service = await import('./index.js')
  expect(service.startMerger).toBeTypeOf('function')
  expect(mocks.client).not.toHaveBeenCalled()
  expect(mocks.broker).not.toHaveBeenCalled()
})
