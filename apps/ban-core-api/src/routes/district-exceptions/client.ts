export interface ExceptionServiceConfiguration {
  origin: string
  token: string
}

export const exceptionServiceConfiguration = (
  environment: Record<string, string | undefined>,
): ExceptionServiceConfiguration | undefined => {
  const origin = environment.DISTRICT_ADMIN_INTERNAL_URL
  const token = environment.DISTRICT_ADMIN_INTERNAL_TOKEN
  if (!origin && !token) return undefined
  if (!origin || !token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    throw new Error('Incomplete administrative service configuration')
  }
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    // ERR_INVALID_URL conserverait sinon l'entrée, potentiellement munie d'identifiants.
    throw new Error('Expected an explicit internal service origin')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Expected an explicit internal service origin')
  }
  return { origin: url.origin, token }
}

export interface ExceptionServiceResult {
  code: number
  body: unknown
}

export interface ExceptionServiceWrite {
  method: 'POST' | 'DELETE'
  body: unknown
}
export type ExceptionServiceClient = (
  cog?: string,
  write?: ExceptionServiceWrite,
) => Promise<ExceptionServiceResult>

const boundedJson = async (response: Response) => {
  if (!response.body) throw new Error('Missing internal response')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > 2 * 1024 * 1024) throw new Error('Internal response exceeds its limit')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const createExceptionServiceClient = (
  configuration: ExceptionServiceConfiguration,
  fetcher: typeof fetch = fetch,
): ExceptionServiceClient => {
  return async (cog, write) => {
    const suffix = cog === undefined ? '' : `/${encodeURIComponent(cog)}`
    const response = await fetcher(
      `${configuration.origin}/internal/district/authorized/cogs${suffix}`,
      {
        method: write?.method ?? 'GET',
        headers: {
          authorization: `Token ${configuration.token}`,
          ...(write ? { 'content-type': 'application/json' } : {}),
        },
        ...(write ? { body: JSON.stringify(write.body) } : {}),
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      },
    )
    if (![200, 201, 400, 413].includes(response.status)) {
      await response.body?.cancel()
      throw new Error('Administrative service unavailable')
    }
    const body = await boundedJson(response)
    if (
      !record(body) ||
      typeof body.date !== 'string' ||
      !Number.isFinite(Date.parse(body.date)) ||
      body.status !== (response.status < 300 ? 'success' : 'error') ||
      typeof body.message !== 'string'
    ) {
      throw new Error('Invalid internal response')
    }
    const result = body.response
    if (response.status === 400 || response.status === 413) {
      return {
        code: response.status,
        body: {
          date: body.date,
          status: 'error',
          message:
            response.status === 413 ? 'Exception request too large' : 'Invalid exception request',
          response: {},
        },
      }
    }
    if (write) {
      if (response.status !== (write.method === 'POST' ? 201 : 200)) {
        throw new Error('Invalid internal response status')
      }
      const keys =
        write.method === 'POST'
          ? ['insertedCount', 'alreadyExist', 'duplicatesInRequest']
          : ['deletedCount', 'notFound', 'duplicatesInRequest']
      if (
        !record(result) ||
        !keys.every((key) => Number.isSafeInteger(result[key]) && Number(result[key]) >= 0)
      ) {
        throw new Error('Invalid internal response')
      }
      return {
        code: response.status,
        body: {
          date: body.date,
          status: body.status,
          message: body.message,
          response: Object.fromEntries(keys.map((key) => [key, result[key]])),
        },
      }
    }
    if (
      cog === undefined
        ? !Array.isArray(result) || !result.every((value) => typeof value === 'string')
        : !record(result) || result.cog !== cog || typeof result.isAuthorized !== 'boolean'
    ) {
      throw new Error('Invalid internal response')
    }
    // La façade transmet uniquement le contrat, jamais les en-têtes ou champs internes.
    return {
      code: response.status,
      body: { date: body.date, status: body.status, message: body.message, response: result },
    }
  }
}
