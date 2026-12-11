import type { ExceptionServiceClient, ExceptionServiceResult } from './client.js'

export function createExceptionHandlers(
  client: ExceptionServiceClient,
  now: () => Date = () => new Date(),
) {
  return async (cog?: string): Promise<ExceptionServiceResult> => {
    try {
      return await client(cog)
    } catch {
      return {
        code: 500,
        body: {
          date: now().toISOString(),
          status: 'error',
          message: 'Internal server error',
          response: {},
        },
      }
    }
  }
}
