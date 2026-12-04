import ms from 'ms'

export const BAN_SESSION_HEADER = 'X-Ban-Session'

export const SESSION_ABSOLUTE_DURATION_MS = ms('12h')
export const SESSION_IDLE_DURATION_MS = ms('2h')
export const SESSION_RETENTION_DURATION_MS = ms('30d')

// Read at call time, not at module load, so tests can change them.
export const getProConnectProviderUrl = () => process.env.PROCONNECT_PROVIDER_URL

export const getProConnectClientId = () => process.env.PROCONNECT_CLIENT_ID
