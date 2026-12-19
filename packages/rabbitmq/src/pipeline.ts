/** Pure definitions: importing this entry loads no environment or connection. */

export type { ConnectionConfig } from 'rascal'

export { exchangesConfig, rabbitExchanges } from './exchanges.js'
export { publishOptions, queueOptions, subscriptionDefaults } from './policies.js'
export type { PublishBroker } from './publish-confirmed.js'
export { PublicationFailed, publishConfirmed } from './publish-confirmed.js'
export { rabbitQueues } from './queues.js'
export { routingKeys } from './routing-keys.js'
export type { RabbitMqBrokerConfig } from './types.js'
