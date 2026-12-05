import type { EventEmitter } from 'node:events'

export interface ConfirmedPublishBroker {
  config: unknown
  publish(
    name: string,
    content: unknown,
    options?: { options: { headers: Record<string, unknown> } },
  ): Promise<EventEmitter & { abort(): void }>
}

/** Une session de publication n'est pas une confirmation du broker. */
export async function publishConfirmed(
  broker: ConfirmedPublishBroker,
  name: string,
  content: unknown,
  headers: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<void> {
  const config = broker.config as {
    publications?: Record<
      string,
      {
        confirm?: boolean
        options?: { mandatory?: boolean; persistent?: boolean }
      }
    >
  }
  const configItem = config?.publications?.[name]
  if (
    configItem?.confirm !== true ||
    configItem.options?.mandatory !== true ||
    configItem.options?.persistent !== true
  ) {
    throw new Error('Publication must be persistent, mandatory and confirmed')
  }
  const session = await broker.publish(name, content, { options: { headers } })
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (failed: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      session.removeListener('success', success)
      session.removeListener('return', failure)
      session.removeListener('close', failure)
      // L'écouteur d'erreur reste présent pour les événements tardifs de la session.
      if (failed) reject(new Error('Publication was not confirmed and routed'))
      else resolve()
    }
    const failure = () => finish(true)
    const success = () => queueMicrotask(() => finish(false))
    const timer = setTimeout(() => {
      failure()
      try {
        session.abort()
      } catch {
        /* L'original reste non acquitté. */
      }
    }, timeoutMs)
    session.on('success', success)
    session.on('return', failure)
    session.on('error', failure)
    session.on('close', failure)
  })
}
