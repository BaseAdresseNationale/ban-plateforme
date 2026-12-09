import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ query: vi.fn(), disconnect: vi.fn() }))
vi.mock('@ban/api', () => ({
  getPrismaClient: () => ({ $queryRaw: mocks.query, $disconnect: mocks.disconnect }),
}))
const { testBdd } = await import('./bddTools.js')

describe('Prisma connection probe cleanup', () => {
  beforeEach(() => {
    mocks.query.mockReset().mockResolvedValue([])
    mocks.disconnect.mockReset().mockResolvedValue(undefined)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('waits for disconnection before completing', async () => {
    let release = () => {}
    mocks.disconnect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    let completed = false
    const result = testBdd().then(() => {
      completed = true
    })
    await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledOnce())
    expect(completed).toBe(false)
    release()
    await result
    expect(completed).toBe(true)
  })

  it('disconnects after a query failure', async () => {
    mocks.query.mockRejectedValueOnce(new Error('Synthetic query failure'))
    await expect(testBdd()).resolves.toBeUndefined()
    expect(mocks.disconnect).toHaveBeenCalledOnce()
    expect(console.error).toHaveBeenCalledOnce()
  })

  it('propagates disconnection failures', async () => {
    const error = new Error('Synthetic disconnection failure')
    mocks.disconnect.mockRejectedValueOnce(error)
    await expect(testBdd()).rejects.toBe(error)
  })
})
