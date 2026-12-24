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

// Plafond du corps AMQP du parcours BAL, indépendant de la taille des trames.
export const maxBalMessageBytes = 128 * 1024 * 1024

export function fitsBalMessage(value: object, maxBytes = maxBalMessageBytes) {
  try {
    return Buffer.byteLength(JSON.stringify(value)) <= maxBytes
  } catch (error) {
    // L'échappement d'un corps invalide peut dépasser la taille d'une chaîne V8.
    if (error instanceof RangeError) return false
    throw error
  }
}
