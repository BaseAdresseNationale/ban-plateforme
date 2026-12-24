import type { ConnectionConfig, RabbitMqBrokerConfig } from '@ban/rabbitmq/pipeline'
import {
  balEnrichers,
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
  subscriptionDefaults,
} from '@ban/rabbitmq/pipeline'

// Un envoi mandatory ne garantit qu'une destination. Déclarer toutes les files avant la lecture.
const downstream = balEnrichers
  .filter((name) => name !== 'ban-district-admin')
  .map(rabbitQueues.service)
const merger = rabbitQueues.service('merger')

export const subscriptions = { enrich: 'administrativeEnrich' } as const
export const publications = {
  enriched: 'administrativeEnriched',
  updated: 'administrativeUpdated',
  retry: 'administrativeRetry',
  failed: 'administrativeFailed',
} as const

export function createAdministrativeRabbitConfig(
  connection: ConnectionConfig,
  vhost = '/',
  queue = rabbitQueues.service('ban-district-admin'),
  retryDelayMs = 30_000,
) {
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 1) {
    throw new Error('Invalid administrative retry delay')
  }
  const retry = `${queue}.retry`
  const failed = `${queue}.dead-letter`
  const confirmed = { confirm: true, options: { ...publishOptions, mandatory: true } }
  return {
    vhosts: {
      [vhost]: {
        connection,
        exchanges: { [rabbitExchanges.pipeline]: exchangesConfig.pipeline },
        queues: {
          ...Object.fromEntries(
            [queue, merger, ...downstream].map((name) => [
              name,
              { assert: true, options: queueOptions },
            ]),
          ),
          [retry]: {
            assert: true,
            options: {
              ...queueOptions,
              messageTtl: retryDelayMs,
              deadLetterExchange: '',
              deadLetterRoutingKey: queue,
              arguments: {
                'x-queue-type': 'quorum',
                'x-dead-letter-strategy': 'at-least-once',
                'x-overflow': 'reject-publish',
              },
            },
          },
          [failed]: { assert: true, options: queueOptions },
        },
        bindings: {
          ...Object.fromEntries(
            downstream.map((destination) => [
              destination,
              {
                source: rabbitExchanges.pipeline,
                destination,
                bindingKey: routingKeys.balEnrichedAdministrativeContext,
              },
            ]),
          ),
          merger: {
            source: rabbitExchanges.pipeline,
            destination: merger,
            bindingKey: routingKeys.balEnrichedAll,
          },
          administrativeInput: {
            source: rabbitExchanges.pipeline,
            destination: queue,
            bindingKey: routingKeys.balParsed,
          },
        },
        subscriptions: { [subscriptions.enrich]: { queue, ...subscriptionDefaults } },
        publications: {
          [publications.enriched]: {
            ...confirmed,
            exchange: rabbitExchanges.pipeline,
            routingKey: routingKeys.balEnrichedAdministrativeContext,
          },
          [publications.updated]: {
            ...confirmed,
            exchange: rabbitExchanges.pipeline,
            routingKey: routingKeys.administrativeContextUpdated,
          },
          [publications.retry]: { ...confirmed, queue: retry },
          [publications.failed]: { ...confirmed, queue: failed },
        },
      },
    },
  } satisfies RabbitMqBrokerConfig
}
