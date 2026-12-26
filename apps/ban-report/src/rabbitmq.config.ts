import type { BrokerConfig, ConnectionConfig } from 'rascal'

import { reportTopology } from '@ban/rabbitmq/report'

export const createReportRabbitConfig = (
  connection: ConnectionConfig,
  vhost = '/',
  prefix = 'ban.report',
  retryDelay = 30_000,
  exchange?: string,
): BrokerConfig => {
  if (!Number.isInteger(retryDelay) || retryDelay < 1) throw new Error('Invalid retry delay')
  const names = reportTopology(prefix)
  if (exchange !== undefined) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(exchange)) throw new Error('Invalid event exchange')
    names.exchange = exchange
  }
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: {
          [names.exchange]: { type: 'topic', assert: true, options: { durable: true } },
        },
        queues: {
          [names.queue]: { assert: true, options: { durable: true } },
          [names.retry]: {
            assert: true,
            options: {
              durable: true,
              messageTtl: retryDelay,
              arguments: {
                'x-queue-type': 'quorum',
                'x-dead-letter-strategy': 'at-least-once',
                'x-overflow': 'reject-publish',
              },
              deadLetterExchange: names.exchange,
              deadLetterRoutingKey: names.routingKey,
            },
          },
          [names.failed]: { assert: true, options: { durable: true } },
        },
        bindings: [
          {
            source: names.exchange,
            destination: names.queue,
            destinationType: 'queue',
            bindingKey: names.routingKey,
          },
        ],
        publications: {
          reportRetry: {
            queue: names.retry,
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
          reportFailed: {
            queue: names.failed,
            confirm: true,
            options: { persistent: true, mandatory: true },
          },
        },
        subscriptions: { reportCollect: { queue: names.queue, prefetch: 1 } },
      },
    },
  }
}
