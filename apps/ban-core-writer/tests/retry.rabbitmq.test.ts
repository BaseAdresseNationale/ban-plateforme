import { createRequire } from 'node:module'

import rascal from 'rascal'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { publishConfirmed } from '@ban/rabbitmq'

import { publications, rabbitmqConfig } from '../src/rabbitmq.config.js'

// Le test protocolaire utilise le client AMQP déjà verrouillé par Rascal.
interface Channel {
  deleteQueue(name: string): Promise<unknown>
  assertQueue(name: string, options: { durable: boolean }): Promise<unknown>
  checkQueue(name: string): Promise<{ messageCount: number }>
  get(
    name: string,
    options: { noAck: boolean },
  ): Promise<false | { content: Buffer; properties: { headers: Record<string, unknown> } }>
  close(): Promise<void>
}
interface Connection {
  createChannel(): Promise<Channel>
  close(): Promise<void>
}
const require = createRequire(import.meta.url)
const raw = createRequire(require.resolve('rascal'))('amqplib') as {
  connect(url: string): Promise<Connection>
}
const enabled = process.env.RUN_BAN_WRITER_RABBIT_TESTS === '1'

describe.skipIf(!enabled)('dedicated RabbitMQ TTL return', () => {
  let broker: rascal.BrokerAsPromised
  let connection: Connection
  let channel: Channel
  beforeAll(async () => {
    const url = new URL(process.env.WRITER_TEST_RABBIT_URL ?? '')
    expect(url.hostname).toBe('127.0.0.1')
    expect(url.username).toBe('bal_test')
    expect(url.port).not.toBe('5672')
    connection = await raw.connect(url.toString())
    channel = await connection.createChannel()
    await channel.deleteQueue('ban.writer.retry.v1')
    const vhost = rabbitmqConfig.vhosts['/']
    broker = await rascal.BrokerAsPromised.create({
      vhosts: {
        '/': {
          ...vhost,
          connection: {
            hostname: url.hostname,
            port: Number(url.port),
            user: 'bal_test',
            password: 'bal_test',
          },
          publications: {
            ...vhost.publications,
            unroutable: {
              exchange: 'ban.pipeline',
              routingKey: 'synthetic.missing',
              confirm: true,
              options: { persistent: true, mandatory: true },
            },
          },
        },
      },
    })
    broker.on('error', () => {})
  })
  afterAll(async () => {
    await broker?.shutdown()
    await channel?.close()
    await connection?.close()
  })
  it('retains the expired message while the target is missing, then routes only to the writer', async () => {
    await channel.deleteQueue('ban.writer')
    await publishConfirmed(
      broker,
      publications.retry,
      { id: 'ttl-fictive', rows: [] },
      { 'writer-attempt': 2 },
    )
    await new Promise((resolve) => setTimeout(resolve, 31_000))
    // Le consumer DL interne retient le message non acquitté : il n'est plus ready.
    expect((await channel.checkQueue('ban.writer.retry.v1')).messageCount).toBe(0)
    await channel.assertQueue('ban.writer', { durable: true })
    let received: Awaited<ReturnType<Channel['get']>> = false
    for (let i = 0; i < 210 && !received; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      received = await channel.get('ban.writer', { noAck: true })
    }
    expect(received).not.toBe(false)
    if (!received) throw new Error('TTL return unavailable')
    expect(JSON.parse(received.content.toString())).toEqual({ id: 'ttl-fictive', rows: [] })
    expect(received.properties.headers['writer-attempt']).toBe(2)
    expect((await channel.checkQueue('ban.writer.retry.v1')).messageCount).toBe(0)
  }, 250_000)
  it('rejects a confirmed but unroutable publication', async () => {
    await expect(publishConfirmed(broker, 'unroutable', {})).rejects.toThrow()
  })
})
