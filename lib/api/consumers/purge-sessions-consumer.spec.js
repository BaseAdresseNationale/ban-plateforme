import {jest} from '@jest/globals'
import ms from 'ms'
import {schedulePurgeSessions} from './purge-sessions-consumer.js'

describe('schedulePurgeSessions', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  test('a failed registration is retried an hour later until it lands', async () => {
    const purgeQueue = {add: jest.fn().mockRejectedValueOnce(new Error('OOM command not allowed')).mockResolvedValue({})}

    await schedulePurgeSessions(purgeQueue)
    expect(purgeQueue.add).toHaveBeenCalledTimes(1)

    await jest.advanceTimersByTimeAsync(ms('1h'))
    expect(purgeQueue.add).toHaveBeenCalledTimes(2)

    await jest.advanceTimersByTimeAsync(ms('1d'))
    expect(purgeQueue.add).toHaveBeenCalledTimes(2)
  })

  test('the purge is registered once a day', async () => {
    const purgeQueue = {add: jest.fn().mockResolvedValue({})}

    await schedulePurgeSessions(purgeQueue)

    expect(purgeQueue.add).toHaveBeenCalledWith({}, {jobId: 'purgeSessionsJobId', repeat: {every: ms('1d')}, removeOnComplete: true})
  })
})
