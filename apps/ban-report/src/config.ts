import { validInternalToken } from './auth.js'

export function reportEnabled(environment: NodeJS.ProcessEnv) {
  const value = environment.BAN_REPORT_ENABLED ?? '0'
  if (value !== '0' && value !== '1') throw new Error('BAN_REPORT_ENABLED must be 0 or 1')
  return value === '1'
}

export function reportDatabase(environment: NodeJS.ProcessEnv) {
  const database = environment.PG_URL
  let protocol: string | undefined
  try {
    protocol = database ? new URL(database).protocol : undefined
  } catch {
    throw new Error('Invalid report database configuration')
  }
  if (!database || !protocol || !['postgres:', 'postgresql:'].includes(protocol))
    throw new Error('Invalid report database configuration')
  return database
}

export function reportConfiguration(environment: NodeJS.ProcessEnv) {
  const database = reportDatabase(environment)
  const token = environment.BAN_REPORT_INTERNAL_TOKEN
  if (!validInternalToken(token)) throw new Error('Invalid report internal token')
  const host = environment.BAN_REPORT_HOST ?? '127.0.0.1'
  const port = Number(environment.BAN_REPORT_PORT ?? '0')
  if (!host || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Invalid report listener configuration')
  return { database, token, host, port }
}
