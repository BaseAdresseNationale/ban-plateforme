import { timingSafeEqual } from 'node:crypto'

import type { ExceptionReadRepository, ExceptionRepository } from './exceptions.js'
import { InvalidExceptionInput } from './exceptions.js'

export const exceptionInternalPath = '/internal/district/authorized/cogs'

export const parseExceptionToken = (value: string | undefined) => {
  if (!value || !/^[A-Za-z0-9_-]{32,128}$/.test(value)) {
    throw new Error('An explicit internal service token is required')
  }
  return value
}

export const isExceptionAuthorized = (authorization: string | undefined, token: string) => {
  const match = /^Token ([A-Za-z0-9_-]{32,128})$/i.exec(authorization ?? '')
  if (!match || match[0] !== authorization) return false
  const expected = Buffer.from(token)
  const supplied = Buffer.from(match[1])
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
}

export interface ExceptionRequest {
  method: string
  pathname: string
  authorization?: string
  body?: unknown
}

export interface ExceptionResponse {
  code: number
  body: unknown
}

export const exceptionResponse = (
  code: number,
  message: string,
  response: unknown,
  now: () => Date,
): ExceptionResponse => ({
  code,
  body: {
    date: now().toISOString(),
    status: code < 300 ? 'success' : 'error',
    message,
    response,
  },
})

export function createExceptionApi(
  repository: ExceptionReadRepository & Partial<Pick<ExceptionRepository, 'add' | 'remove'>>,
  token: string,
  now: () => Date = () => new Date(),
) {
  parseExceptionToken(token)
  return async (request: ExceptionRequest): Promise<ExceptionResponse> => {
    if (!isExceptionAuthorized(request.authorization, token)) {
      return { code: 401, body: { error: 'Authentication required' } }
    }
    try {
      const path = request.pathname.replace(/\/$/, '')
      if (request.method === 'DELETE' && path === exceptionInternalPath && repository.remove) {
        const result = await repository.remove(request.body)
        const message =
          `${result.deletedCount} COG(s) successfully removed` +
          (result.notFound > 0 ? `, ${result.notFound} not found` : '') +
          (result.duplicatesInRequest > 0
            ? `, ${result.duplicatesInRequest} duplicates in request`
            : '')
        return exceptionResponse(200, message, result, now)
      }
      if (request.method === 'POST' && path === exceptionInternalPath && repository.add) {
        const result = await repository.add(request.body)
        const message =
          `${result.insertedCount} COG(s) successfully authorized` +
          (result.alreadyExist > 0 ? `, ${result.alreadyExist} already existed` : '') +
          (result.duplicatesInRequest > 0
            ? `, ${result.duplicatesInRequest} duplicates in request`
            : '')
        return exceptionResponse(201, message, result, now)
      }
      if (request.method === 'GET' && path === exceptionInternalPath) {
        return exceptionResponse(
          200,
          'Authorized COGs successfully retrieved',
          await repository.list(),
          now,
        )
      }
      if (request.method === 'GET' && path.startsWith(`${exceptionInternalPath}/`)) {
        const segment = path.slice(exceptionInternalPath.length + 1)
        if (segment.includes('/')) return exceptionResponse(404, 'Route not found', {}, now)
        const cog = decodeURIComponent(segment)
        return exceptionResponse(
          200,
          'COG status retrieved',
          { cog, isAuthorized: await repository.has(cog) },
          now,
        )
      }
      return exceptionResponse(404, 'Route not found', {}, now)
    } catch (error) {
      if (error instanceof URIError || error instanceof InvalidExceptionInput) {
        return exceptionResponse(400, 'Invalid exception request', {}, now)
      }
      return exceptionResponse(500, 'Internal server error', {}, now)
    }
  }
}
