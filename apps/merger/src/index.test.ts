import { afterEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ client: vi.fn(), broker: vi.fn(), store: vi.fn() }))
vi.mock('mongodb', () => ({ MongoClient: mocks.client }))
vi.mock('rascal', () => ({ default: { BrokerAsPromised: { create: mocks.broker } } }))
vi.mock('./mongoStore.js', () => ({
  bodyCleanupIntervalSeconds: 300,
  createMongoMergerStore: mocks.store,
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function configureMerger(retention?: string) {
  vi.stubEnv('MERGER_MONGO_URL', 'mongodb://127.0.0.1:1')
  vi.stubEnv('MERGER_MONGO_DB', 'fictive')
  vi.stubEnv('MERGER_BODY_RETENTION_SECONDS', retention)
}

function mockMerger() {
  const db = {}
  const sweep = vi.fn().mockResolvedValue({ cleaned: 0, failed: 0, overdue: 0 })
  const initializeCleanup = vi.fn().mockResolvedValue(undefined)
  mocks.client.mockImplementation(function (this: object) {
    Object.assign(this, { connect: vi.fn(), close: vi.fn(), db: () => db })
  })
  mocks.broker.mockResolvedValue({ subscribe: vi.fn().mockResolvedValue({ on: vi.fn() }) })
  mocks.store.mockReturnValue({ initializeCleanup, cleanPublishedBatch: sweep })
  return { db, sweep, initializeCleanup }
}

it('loads the service without opening MongoDB or RabbitMQ', async () => {
  const service = await import('./index.js')
  expect(service.startMerger).toBeTypeOf('function')
  expect(mocks.client).not.toHaveBeenCalled()
  expect(mocks.broker).not.toHaveBeenCalled()
})

it.each(['', '-1', '0.5', '2147483648'])(
  'rejects invalid retention %j before connecting',
  async (value) => {
    configureMerger(value)
    const { startMerger } = await import('./index.js')
    await expect(startMerger()).rejects.toThrow('MERGER_BODY_RETENTION_SECONDS')
    expect(mocks.client).not.toHaveBeenCalled()
    expect(mocks.broker).not.toHaveBeenCalled()
  },
)

it('defaults to immediate eligibility and starts the sweep after initialization', async () => {
  vi.useFakeTimers()
  configureMerger()
  const { db, sweep, initializeCleanup } = mockMerger()
  const { startMerger } = await import('./index.js')
  await startMerger()
  expect(mocks.store).toHaveBeenCalledWith(db, 0)
  expect(initializeCleanup).toHaveBeenCalledBefore(sweep)
  expect(sweep).toHaveBeenCalledOnce()
})

it('waits for a sweep to finish and schedules another after a failure', async () => {
  vi.useFakeTimers()
  configureMerger('60')
  const { db, sweep } = mockMerger()
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  let rejectSweep = (_error: Error) => {}
  sweep.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectSweep = reject
      }),
  )
  const { startMerger } = await import('./index.js')
  await startMerger()
  expect(mocks.store).toHaveBeenCalledWith(db, 60)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(sweep).toHaveBeenCalledOnce()
  rejectSweep(new Error('Fictive database interruption'))
  await vi.advanceTimersByTimeAsync(300_000)
  expect(log).toHaveBeenCalledWith('[merger] Nettoyage périodique indisponible')
  expect(sweep).toHaveBeenCalledTimes(2)
})
