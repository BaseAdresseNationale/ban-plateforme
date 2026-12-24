import { logger } from '@ban/tools'

import { type ApiResponseWriter, handleApiResponse } from '../../../helper/handleApiResponse.js'
import { BrokerUnavailable } from '../../../rabbitmq.broker.js'

// PostgreSQL connection exceptions, resource limits, shutdown, socket and pool timeouts.
function postgresUnavailable(error: unknown) {
  if (!(error instanceof Error)) return false
  const code = 'code' in error ? String(error.code) : ''
  return (
    /^(08...|53...|57P0[123]|ECONN\w+|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|ETIMEDOUT)$/.test(
      code,
    ) ||
    /^(Connection terminated|Connection ended|Connection closed|Query read timeout|timeout exceeded when trying to connect)/i.test(
      error.message,
    )
  )
}

export function exportFailure(
  res: ApiResponseWriter,
  error: unknown,
  operation: 'full' | 'diff' | 'report' = 'report',
) {
  const broker = error instanceof BrokerUnavailable
  const unavailable = broker || postgresUnavailable(error)
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  // Seuls les codes SQLSTATE et réseau usuels sont admis. Ni message, ni jeton.
  const reason = broker
    ? 'rabbitmq'
    : /^(?:[0-9A-Z]{5}|ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ETIMEDOUT)$/.test(
          code,
        )
      ? code
      : unavailable
        ? 'postgresql'
        : 'internal'
  logger.error(`[ban-core-api] Export ${operation} failed (${reason})`)
  if (unavailable)
    return handleApiResponse(
      res,
      503,
      'Export service unavailable',
      broker && error.exportToken ? { token: error.exportToken } : {},
    )
  return handleApiResponse(res, 500, 'Internal server error', {})
}
