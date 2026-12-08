/** Explicit runtime configuration, without dotenv, sockets or clients at import. */
export const readRabbitEnvironment = (env: Record<string, string | undefined>) => {
  const required = (key: string) => {
    const value = env[key]
    if (!value) throw new Error('Missing pipeline runtime configuration')
    return value
  }
  const port = Number(required('RABBITMQ_PORT'))
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid pipeline broker port')
  return {
    connection: {
      protocol: 'amqp' as const,
      hostname: required('RABBITMQ_HOST'),
      port,
      user: required('RABBITMQ_USER'),
      password: required('RABBITMQ_PASSWORD'),
    },
    vhost: env.RABBITMQ_VHOST || '/',
  }
}
export const readMongoEnvironment = (env: Record<string, string | undefined>) => {
  const host = env.MONGO_HOST,
    db = env.MONGO_DB
  if (!host || !db || !/^[a-zA-Z0-9_-]{1,63}$/.test(db))
    throw new Error('Invalid pipeline Mongo configuration')
  const user = env.MONGO_USER,
    password = env.MONGO_PASSWORD
  if (Boolean(user) !== Boolean(password)) throw new Error('Incomplete pipeline Mongo credentials')
  if (user && password)
    return {
      db,
      url: `mongodb+srv://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}/?replicaSet=replicaset&tls=true&authSource=admin&readPreference=primary`,
    }
  const port = Number(env.MONGO_PORT)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid pipeline Mongo port')
  return { db, url: `mongodb://${host.includes(':') ? `[${host}]` : host}:${port}` }
}
