/** Pure definitions: importing this entry loads no environment or connection. */

export type { ConnectionConfig } from 'rascal'

export {
  type AdministrativeContextUpdate,
  parseAdministrativeContextUpdate,
} from './administrative-context.js'
export { exchangesConfig, rabbitExchanges } from './exchanges.js'
export { publishOptions, queueOptions, subscriptionDefaults } from './policies.js'
export {
  type ConfirmedPublishBroker,
  PublicationFailed,
  type PublishBroker,
  publishConfirmed,
} from './publish-confirmed.js'
export { rabbitQueues } from './queues.js'

import { routingKeys as pipelineRoutingKeys } from './routing-keys.js'

export const routingKeys = { ...pipelineRoutingKeys, balEnrich: 'bal.enrich' } as const
export type { RabbitMqBrokerConfig } from './types.js'
