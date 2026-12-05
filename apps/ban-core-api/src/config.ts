export const readCoreApiConfig = (env: NodeJS.ProcessEnv) => {
  const rawPort = env.BAN_CORE_API_PORT || env.PORT || '3000'
  const port = Number(rawPort)
  const host = env.BAN_CORE_API_HOST ?? '0.0.0.0'
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 0 || port > 65535 || !host.trim())
    throw new Error('Invalid API listener configuration')
  const database = env.MONGO_DB
  if (!database || !/^[\w.-]+$/.test(database)) throw new Error('Invalid lookup MongoDB database')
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
    uri = `mongodb://${auth}${mongoHost}:${mongoPort}`
  }
  // The driver validates full MongoDB syntax, including valid multi-host replica-set URIs.
  if (!/^mongodb(?:\+srv)?:\/\/[^/?#]+/.test(uri))
    throw new Error('Invalid lookup MongoDB configuration')
  return { port, host, mongoUri: uri, mongoDatabase: database }
}
