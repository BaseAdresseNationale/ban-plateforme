/** Pure definitions: importing this entry loads no environment or connection. */

export type { ConnectionConfig } from 'rascal'

export {
  type AdministrativeContextUpdate,
  parseAdministrativeContextUpdate,
} from './administrative-context.js'
export { balEnrichers } from './bal-types.js'
export { exchangesConfig, rabbitExchanges } from './exchanges.js'
export { publishOptions, queueOptions, subscriptionDefaults } from './policies.js'
export {
  type ConfirmedPublishBroker,
  PublicationFailed,
  type PublishBroker,
  publishConfirmed,
} from './publish-confirmed.js'
export { rabbitQueues } from './queues.js'
export { routingKeys } from './routing-keys.js'
export { shutdownFailedBroker } from './shutdown.js'
export type { RabbitMqBrokerConfig } from './types.js'
