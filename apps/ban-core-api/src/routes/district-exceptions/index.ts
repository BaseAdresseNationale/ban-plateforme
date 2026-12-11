import express from 'express'

import type { ExceptionServiceClient } from './client.js'
import { createExceptionServiceClient, exceptionServiceConfiguration } from './client.js'
import { createExceptionHandlers } from './handlers.js'

export const createDistrictExceptionsRouter = (client: ExceptionServiceClient) => {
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
  return router
}

export const districtExceptionsRouterFromEnvironment = (
  environment: Record<string, string | undefined> = process.env,
) => {
  const configuration = exceptionServiceConfiguration(environment)
  return configuration
    ? createDistrictExceptionsRouter(createExceptionServiceClient(configuration))
    : undefined
}
