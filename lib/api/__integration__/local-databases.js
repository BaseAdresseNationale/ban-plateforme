// Integration tests insert and delete rows, and the production image ships them.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'db-postgres', 'db-mongo'])

const readHost = url => {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

export const assertLocalDatabases = ({POSTGRES_URL, MONGODB_URL, CLOUD_ENV, NODE_ENV} = process.env) => {
  const isLocal = LOCAL_HOSTS.has(POSTGRES_URL)
    && LOCAL_HOSTS.has(readHost(MONGODB_URL))
    && CLOUD_ENV !== 'true'
    && NODE_ENV !== 'production'

  if (!isLocal) {
    throw new Error(`Integration tests only run against the local Docker stack (POSTGRES_URL=${POSTGRES_URL}, MongoDB host=${readHost(MONGODB_URL)}, CLOUD_ENV=${CLOUD_ENV}, NODE_ENV=${NODE_ENV})`)
  }
}
