import ms from 'ms'

export const BAN_SESSION_HEADER = 'X-Ban-Session'

const DEFAULT_ABSOLUTE_DURATION = '12h'
const DEFAULT_IDLE_DURATION = '2h'
const DEFAULT_RETENTION_DURATION = '30d'

// Read at call time, not at module load, so tests can change them.
export const getProConnectProviderUrl = () => process.env.PROCONNECT_PROVIDER_URL

export const getProConnectClientId = () => process.env.PROCONNECT_CLIENT_ID

// A negative retention would move the purge cutoff into the future and delete active sessions.
const readDurationMs = ({name, fallback}) => {
  const value = process.env[name] || fallback
  const durationMs = ms(value)
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`${name} must be a positive duration such as 12h, got "${value}"`)
  }

  return durationMs
}

export const getSessionAbsoluteDurationMs = () => readDurationMs({name: 'BAN_SESSION_ABSOLUTE_DURATION', fallback: DEFAULT_ABSOLUTE_DURATION})

export const getSessionIdleDurationMs = () => readDurationMs({name: 'BAN_SESSION_IDLE_DURATION', fallback: DEFAULT_IDLE_DURATION})

export const getSessionRetentionDurationMs = () => readDurationMs({name: 'BAN_SESSION_RETENTION_DURATION', fallback: DEFAULT_RETENTION_DURATION})

export const isLegacySessionModeEnabled = () => process.env.BAN_SESSION_LEGACY_MODE_ENABLED === 'true'
