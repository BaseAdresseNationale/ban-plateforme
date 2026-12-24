import { parsePostalTokens } from './auth.js'

export const defaultToleranceMeters = 10

export function postalTolerance(env: NodeJS.ProcessEnv) {
  const raw = env.POSTAL_CODE_TOLERANCE_METERS
  if (raw === undefined) return defaultToleranceMeters
  if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw new Error('POSTAL_CODE_TOLERANCE_METERS must be a non-negative distance in metres')
  }
  return Number(raw)
}

export function postalDatabaseUrl(value: string | undefined) {
  try {
    const database = new URL(value ?? '')
    const hosts = database.searchParams.getAll('host')
    const socket = hosts.length === 1 && hosts[0].startsWith('/') && !/[\0\r\n]/.test(hosts[0])
    if (
      !['postgres:', 'postgresql:'].includes(database.protocol) ||
      (!database.hostname && !socket) ||
      database.pathname.length < 2
    ) {
      throw new Error('Invalid database destination')
    }
    return database
  } catch {
    throw new Error('A valid PostgreSQL PG_URL is required')
  }
}

export function loadPostalConfig(env: NodeJS.ProcessEnv) {
  postalDatabaseUrl(env.PG_URL)
  const tokens = parsePostalTokens(env.POSTAL_CODE_ADMIN_TOKEN)
  const admin = env.POSTAL_CODE_ADMIN_ENABLED ?? 'false'
  if (!['true', 'false'].includes(admin)) {
    throw new Error('POSTAL_CODE_ADMIN_ENABLED must be true or false')
  }
  const rawPort = env.POSTAL_CODE_PORT ?? '0'
  if (!/^\d+$/.test(rawPort) || Number(rawPort) > 65535) {
    throw new Error('POSTAL_CODE_PORT must be an integer between 0 and 65535')
  }
  const host = env.POSTAL_CODE_HOST ?? '127.0.0.1'
  if (!['127.0.0.1', '::1', '0.0.0.0'].includes(host)) {
    throw new Error('Invalid POSTAL_CODE_HOST')
  }
  return {
    tokens,
    toleranceMeters: postalTolerance(env),
    port: Number(rawPort),
    host,
    adminEnabled: admin === 'true',
  }
}
