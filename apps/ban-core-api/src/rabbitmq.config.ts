import {
  type RabbitMqBrokerConfig,
  connectionConfig,
  exchangesConfig,
  publishOptions,
  queueOptions,
  rabbitExchanges,
  rabbitQueues,
  routingKeys,
} from '@ban/rabbitmq'

const commandsExchangeName = rabbitExchanges.commands
const pipelineExchangeName = rabbitExchanges.pipeline
const parserQueueName = rabbitQueues.service('parser')

export const publications = {
  legacyBalUploaded: routingKeys.balUploaded,
  balUploaded: 'balUploaded',
  exportRequested: 'exportRequested',
} as const

const balUploadedPublication = {
  exchange: pipelineExchangeName,
  routingKey: routingKeys.balUploaded,
  confirm: true,
  options: { ...publishOptions, mandatory: true },
} as const

const exportRequestedPublication = {
  exchange: commandsExchangeName,
  routingKey: routingKeys.exportRequested,
  confirm: true,
  options: { ...publishOptions, mandatory: true },
} as const

export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: {
        ...connectionConfig,
        socketOptions: { timeout: 3_000 },
        options: { heartbeat: 10 },
      },
      exchanges: {
        [commandsExchangeName]: exchangesConfig.commands,
        [pipelineExchangeName]: exchangesConfig.pipeline,
      },
      queues: {
        [parserQueueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings: {
        [`${pipelineExchangeName}[${routingKeys.balUploaded}] -> ${parserQueueName}`]: {
          source: pipelineExchangeName,
          destination: parserQueueName,
          bindingKey: routingKeys.balUploaded,
        },
      },
      publications: {
        [publications.legacyBalUploaded]: { ...balUploadedPublication },
        [publications.balUploaded]: { ...balUploadedPublication },
        [publications.exportRequested]: { ...exportRequestedPublication },
      },
    },
  },
} satisfies RabbitMqBrokerConfig

/** amqplib transmet ces options au socket avant que Rascal enregistre le vhost. */
export function rabbitmqConfigForAttempt(signal: AbortSignal) {
  const vhost = rabbitmqConfig.vhosts['/']
  const socketOptions = { ...vhost.connection.socketOptions, signal }
  return {
    vhosts: { '/': { ...vhost, connection: { ...vhost.connection, socketOptions } } },
  } satisfies RabbitMqBrokerConfig
}
