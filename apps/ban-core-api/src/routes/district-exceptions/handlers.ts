import type {
  ExceptionServiceClient,
  ExceptionServiceResult,
  ExceptionServiceWrite,
} from './client.js'

export function createExceptionHandlers(
  client: ExceptionServiceClient,
  now: () => Date = () => new Date(),
) {
  return async (cog?: string, write?: ExceptionServiceWrite): Promise<ExceptionServiceResult> => {
    try {
      return write ? await client(cog, write) : await client(cog)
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
