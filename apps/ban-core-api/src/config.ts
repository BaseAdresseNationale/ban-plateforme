import { isIPv6 } from 'node:net'

export function readReportUrl(env: NodeJS.ProcessEnv) {
  const value = env.BAN_REPORT_ENABLED ?? '0'
  if (value === '0') return undefined
  if (value !== '1') throw new Error('BAN_REPORT_ENABLED must be 0 or 1')
  if (!env.BAN_REPORT_URL) throw new Error('Missing BAN_REPORT_URL')
  return env.BAN_REPORT_URL
}

export const readCoreApiConfig = (env: NodeJS.ProcessEnv) => {
  if (env.PG_URL !== undefined) {
    const url = URL.parse(env.PG_URL)
    if (
      !url ||
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname ||
      url.pathname.length < 2
    )
      throw new Error('Invalid API PostgreSQL configuration')
  }
  if (
    env.RABBITMQ_PORT !== undefined &&
    (!/^\d+$/.test(env.RABBITMQ_PORT) ||
      Number(env.RABBITMQ_PORT) < 1 ||
      Number(env.RABBITMQ_PORT) > 65535)
  )
    throw new Error('Invalid API RabbitMQ configuration')
  const rawPort = env.BAN_CORE_API_PORT || env.PORT || '3000'
  const port = Number(rawPort)
  const host = env.BAN_CORE_API_HOST ?? '0.0.0.0'
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 0 || port > 65535 || !host.trim())
    throw new Error('Invalid API listener configuration')
  const database = env.MONGO_DB
  if (!database || !/^[\w-]+$/.test(database)) throw new Error('Invalid lookup MongoDB database')
  let uri = env.MONGO_URI
  if (!uri) {
    const mongoHost = env.MONGO_HOST
    const mongoPort = Number(env.MONGO_PORT)
    if (!mongoHost || !Number.isInteger(mongoPort) || mongoPort < 1 || mongoPort > 65535)
      throw new Error('Invalid lookup MongoDB configuration')
    const user = env.MONGO_USER ?? '',
      password = env.MONGO_PASSWORD ?? ''
    if (Boolean(user) !== Boolean(password))
      throw new Error('Incomplete lookup MongoDB authentication')
    const auth = user ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : ''
    const server = isIPv6(mongoHost) ? `[${mongoHost}]` : mongoHost
    uri = `mongodb://${auth}${server}:${mongoPort}`
  }
  // The driver validates full MongoDB syntax, including valid multi-host replica-set URIs.
  if (!/^mongodb(?:\+srv)?:\/\/[^/?#]+/.test(uri))
    throw new Error('Invalid lookup MongoDB configuration')
  return { port, host, mongoUri: uri, mongoDatabase: database }
}

export function readReportClientTokens(env: NodeJS.ProcessEnv) {
  return (
    env.BAN_API_AUTHORIZED_TOKENS?.split(',')
      .map((token) => token.trim())
      .filter(Boolean) ?? []
  )
}
