import { expect, it } from 'vitest'

import { createReportRabbitConfig } from './rabbitmq.config.js'

it('routes persistent retries back through the durable collector', () => {
  const config = createReportRabbitConfig(
    { hostname: '127.0.0.1', port: 1 },
    'test-vhost',
    'test-report',
  )
  const vhost = config.vhosts?.['test-vhost']
  const queues = vhost?.queues
  if (!queues || Array.isArray(queues)) throw new Error('Expected named queues')
  expect(queues['test-report.collect.retry'].options).toMatchObject({
    durable: true,
    messageTtl: 30_000,
    arguments: {
      'x-queue-type': 'quorum',
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    },
    deadLetterExchange: 'test-report.events',
    deadLetterRoutingKey: 'report.event.v1',
  })
  expect(vhost?.publications?.reportRetry).toMatchObject({
    confirm: true,
    options: { persistent: true, mandatory: true },
  })
})
