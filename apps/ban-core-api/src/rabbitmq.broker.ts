import type { BrokerAsPromised } from 'rascal'

import { publishConfirmed, shutdownFailedBroker } from '@ban/rabbitmq/pipeline'

type RabbitMqBroker = Awaited<ReturnType<typeof BrokerAsPromised.create>>

let active: RabbitMqBroker | undefined

export class BrokerUnavailable extends Error {
  exportToken?: string

  constructor() {
    super('RabbitMQ unavailable')
  }
}

export const brokerAvailable = () => Boolean(active)

/** Retry creation only. Once connected, Rascal owns reconnection and topology recovery. */
export async function startBroker(connect: (signal: AbortSignal) => Promise<RabbitMqBroker>) {
  let broker: RabbitMqBroker | undefined
  let retry: NodeJS.Timeout | undefined
  let connecting: Promise<void> | undefined
  let stopped = false
  let delay = 1_000
  const unavailable = () => {
    if (active === broker) active = undefined
  }
  const available = () => {
    if (!stopped) active = broker
  }

  async function attempt() {
    const transport = new AbortController()
    try {
      broker = await connect(transport.signal)
    } catch (error) {
      // Si la déclaration d’une file échoue, Rascal ne connaît pas encore ce vhost.
      // Fermer aussi son socket avant de créer un nouveau transport.
      transport.abort()
      await shutdownFailedBroker(error)
      if (stopped) return
      retry = setTimeout(() => {
        connecting = attempt().catch(() => console.error('[ban-core-api] Broker cleanup failed'))
      }, delay).unref()
      delay = Math.min(delay * 2, 30_000)
      return
    }
    broker.on('error', () => console.error('[ban-core-api] Broker unavailable'))
    broker.on('disconnect', unavailable)
    broker.on('blocked', unavailable)
    broker.on('unblocked', available)
    broker.on('vhost_initialised', available)
    available()
  }

  // Give local startup a chance to finish, but never block independent HTTP routes
  // on a slow AMQP handshake or topology declaration.
  connecting = attempt()
  let deadline: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      connecting,
      new Promise<void>((done) => {
        deadline = setTimeout(done, 1_000)
      }),
    ])
  } finally {
    clearTimeout(deadline)
  }
  return async () => {
    stopped = true
    clearTimeout(retry)
    unavailable()
    await connecting
    await broker?.shutdown()
  }
}

export const publishRabbitMqMessage = async (publication: string, message: unknown) => {
  if (!active) throw new BrokerUnavailable()
  try {
    await publishConfirmed(active, publication, message)
  } catch {
    throw new BrokerUnavailable()
  }
}
