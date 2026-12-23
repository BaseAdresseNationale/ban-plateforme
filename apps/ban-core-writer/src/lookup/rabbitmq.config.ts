import type { ConnectionConfig, RabbitMqBrokerConfig } from '@ban/rabbitmq/pipeline'
import {
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

import { administrativePublications } from '../administrative-context.js'

export const lookupSubscriptions = {
  ready: 'lookupReady',
  administrative: 'lookupAdministrative',
} as const
export const lookupPublications = { retry: 'lookupRetry', failed: 'lookupFailed' } as const
export const createLookupRabbitConfig = (
  connection: ConnectionConfig,
  vhost = '/',
  queue = rabbitQueues.service('lookup-writer'),
  delay = 30_000,
  admin = `${queue}.administrative`,
): RabbitMqBrokerConfig => {
  const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }
  const queues = Object.fromEntries(
    [queue, admin].flatMap((name) => [
      [name, { assert: true, options: queueOptions }],
      [
        `${name}.retry`,
        {
          assert: true,
          options: {
            ...queueOptions,
            messageTtl: delay,
            deadLetterExchange: '',
            deadLetterRoutingKey: name,
            arguments: {
              'x-queue-type': 'quorum',
              'x-dead-letter-strategy': 'at-least-once',
              'x-overflow': 'reject-publish',
            },
          },
        },
      ],
      [`${name}.dead-letter`, { assert: true, options: queueOptions }],
    ]),
  )
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: { [rabbitExchanges.pipeline]: exchangesConfig.pipeline },
        queues,
        bindings: {
          lookupInput: {
            source: rabbitExchanges.pipeline,
            destination: queue,
            bindingKey: routingKeys.balLookupAccepted,
          },
          lookupAdministrative: {
            source: rabbitExchanges.pipeline,
            destination: admin,
            bindingKey: routingKeys.administrativeContextUpdated,
          },
        },
        subscriptions: {
          [lookupSubscriptions.ready]: { queue, ...subscriptionDefaults },
          [lookupSubscriptions.administrative]: { queue: admin, ...subscriptionDefaults },
        },
        publications: {
          [lookupPublications.retry]: { ...confirmed, queue: `${queue}.retry` },
          [lookupPublications.failed]: { ...confirmed, queue: `${queue}.dead-letter` },
          [administrativePublications.retry]: { ...confirmed, queue: `${admin}.retry` },
          [administrativePublications.failed]: { ...confirmed, queue: `${admin}.dead-letter` },
        },
      },
    },
  }
}
