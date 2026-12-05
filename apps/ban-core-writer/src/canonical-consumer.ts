import type { Recovery } from 'rascal'

/** Existing canonical persistence remains distinct; a failed write is never acknowledged as success. */
export const createCanonicalConsumer =
  (persist: (content: unknown) => Promise<void>, report: () => void = () => {}) =>
  async (content: unknown, ack: (error?: Error, recovery?: Recovery) => unknown): Promise<void> => {
    let failed = false
    try {
      await persist(content)
    } catch {
      failed = true
    }
    if (failed) {
      report()
      await ack(new Error('Canonical BAN persistence requires retry'), {
        strategy: 'nack',
        requeue: true,
        defer: 5_000,
      })
      return
    }
    await ack()
  }
