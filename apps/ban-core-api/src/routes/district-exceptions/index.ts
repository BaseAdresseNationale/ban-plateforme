import { timingSafeEqual } from 'node:crypto'

import type { ErrorRequestHandler, RequestHandler } from 'express'
import express from 'express'

import type { ExceptionServiceClient } from './client.js'
import { createExceptionServiceClient, exceptionServiceConfiguration } from './client.js'
import { createExceptionHandlers } from './handlers.js'

export const exceptionWriteAuthorization =
  (tokens: readonly string[]): RequestHandler =>
  (request, response, next) => {
    const [scheme, token] = request.get('authorization')?.split(' ') ?? []
    let message: string | undefined
    if (!scheme) message = 'Authentication required'
    else if (scheme.toLowerCase() !== 'token') message = 'Unsupported authentication scheme'
    else if (!token) message = 'Auth token required'
    else if (
      token.length !== 36 ||
      !tokens.some((expected) => {
        const supplied = Buffer.from(token)
        const reference = Buffer.from(expected)
        return supplied.length === reference.length && timingSafeEqual(supplied, reference)
      })
    )
      message = 'Invalid token'
    if (message) {
      response.status(401).json({ error: message })
      return
    }
    next()
  }

export const createDistrictExceptionsRouter = (
  client: ExceptionServiceClient,
  tokens: readonly string[] = [],
) => {
  const router = express.Router()
  const handle = createExceptionHandlers(client)
  router.get('/', async (_request, response) => {
    const result = await handle()
    response.status(result.code).json(result.body)
  })
  router.get('/:cog', async (request, response) => {
    const result = await handle(request.params.cog)
    response.status(result.code).json(result.body)
  })
  router.post(
    '/',
    exceptionWriteAuthorization(tokens),
    express.json({ limit: '64kb', strict: true }),
    async (request, response) => {
      const result = await handle(undefined, { method: 'POST', body: request.body })
      response.status(result.code).json(result.body)
    },
  )
  router.delete(
    '/',
    exceptionWriteAuthorization(tokens),
    express.json({ limit: '64kb', strict: true }),
    async (request, response) => {
      const result = await handle(undefined, { method: 'DELETE', body: request.body })
      response.status(result.code).json(result.body)
    },
  )
  const bodyError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 400
    const code = status === 413 ? 413 : 400
    response.status(code).json({
      date: new Date().toISOString(),
      status: 'error',
      message: code === 413 ? 'Exception request too large' : 'Invalid JSON body',
      response: {},
    })
  }
  router.use(bodyError)
  return router
}

export const districtExceptionsRouterFromEnvironment = (
  environment: Record<string, string | undefined> = process.env,
) => {
  const configuration = exceptionServiceConfiguration(environment)
  if (
    configuration &&
    environment.BAN_API_AUTHORIZED_TOKENS?.split(',').some(
      (token) => token.trim() === configuration.token,
    )
  ) {
    throw new Error('Public client and internal service tokens must be distinct')
  }
  return configuration
    ? createDistrictExceptionsRouter(
        createExceptionServiceClient(configuration),
        environment.BAN_API_AUTHORIZED_TOKENS?.split(',')
          .map((token) => token.trim())
          .filter((token) => token.length === 36 && !/\s/.test(token)) ?? [],
      )
    : undefined
}
