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
  vi.stubEnv('MERGER_STALL_SECONDS', undefined)
  vi.stubEnv('BAN_REPORT_ENABLED', undefined)
}

function mockMerger() {
  const db = {}
  const sweep = vi.fn().mockResolvedValue({ cleaned: 0, failed: 0, overdue: 0 })
  const initializeCleanup = vi.fn().mockResolvedValue(undefined)
  mocks.client.mockImplementation(function (this: object) {
    Object.assign(this, { connect: vi.fn(), close: vi.fn(), db: () => db })
  })
  mocks.broker.mockResolvedValue({
    on: vi.fn(),
    subscribe: vi.fn().mockResolvedValue({ on: vi.fn() }),
  })
  const detectStalls = vi.fn().mockResolvedValue(0)
  const reportBlockages = vi.fn().mockResolvedValue(undefined)
  mocks.store.mockReturnValue({
    initializeCleanup,
    cleanPublishedBatch: sweep,
    detectStalls,
    reportBlockages,
  })
  return { db, sweep, initializeCleanup, detectStalls, reportBlockages }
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

it.each(['', '-1', '0', '0.5', '2147483648'])(
  'rejects invalid stall threshold %j',
  async (value) => {
    configureMerger()
    vi.stubEnv('MERGER_STALL_SECONDS', value)
    const { startMerger } = await import('./index.js')
    await expect(startMerger()).rejects.toThrow('MERGER_STALL_SECONDS')
    expect(mocks.client).not.toHaveBeenCalled()
  },
)

it('checks stalled deposits independently of cleanup and retries after a failure', async () => {
  vi.useFakeTimers()
  configureMerger()
  const { detectStalls, sweep } = mockMerger()
  detectStalls.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(2)
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { startMerger } = await import('./index.js')
  await startMerger()
  expect(detectStalls).toHaveBeenCalledWith(3600)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(error).toHaveBeenCalledExactlyOnceWith(
    '[merger] Détection des dépôts en attente indisponible',
  )
  expect(warn).toHaveBeenCalledExactlyOnceWith('[merger] Dépôts en attente prolongée', {
    detected: 2,
  })
  expect(sweep).toHaveBeenCalledTimes(2)
})

it.each([undefined, '0', '1'])('only routes alerts when enabled (%s)', async (enabled) => {
  vi.useFakeTimers()
  configureMerger()
  vi.stubEnv('BAN_REPORT_ENABLED', enabled)
  vi.stubEnv('MERGER_STALL_SECONDS', '90')
  const { reportBlockages, detectStalls } = mockMerger()
  const { startMerger } = await import('./index.js')
  await startMerger()
  await vi.advanceTimersByTimeAsync(0)
  expect(reportBlockages).toHaveBeenCalledTimes(enabled === '1' ? 1 : 0)
  expect(detectStalls).toHaveBeenCalledWith(90)
})

it('keeps processing after an alert publication fails without logging the payload', async () => {
  vi.useFakeTimers()
  configureMerger()
  vi.stubEnv('BAN_REPORT_ENABLED', '1')
  const { reportBlockages, sweep } = mockMerger()
  reportBlockages.mockRejectedValueOnce(new Error('private'))
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { startMerger } = await import('./index.js')
  await startMerger()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(reportBlockages).toHaveBeenCalledTimes(2)
  expect(sweep).toHaveBeenCalledTimes(2)
  expect(error).toHaveBeenCalledExactlyOnceWith('[merger] Signalement différé')
})
