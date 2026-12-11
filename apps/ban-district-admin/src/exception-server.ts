import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ExceptionRequest, ExceptionResponse } from './exception-api.js'
import {
  createExceptionApi,
  exceptionResponse,
  isExceptionAuthorized,
  parseExceptionToken,
} from './exception-api.js'
import { createExceptionRepository } from './exceptions.js'
import { validateDatabaseUrl } from './index.js'
import type { Database } from './repository.js'

export interface ExceptionServerConfiguration {
  token: string
  host: string
  port: number
}

export const parseExceptionServerConfiguration = (
  environment: Record<string, string | undefined>,
): ExceptionServerConfiguration => {
  const token = parseExceptionToken(environment.DISTRICT_ADMIN_INTERNAL_TOKEN)
  const host = environment.DISTRICT_ADMIN_HTTP_HOST ?? '127.0.0.1'
  const port = Number(environment.DISTRICT_ADMIN_HTTP_PORT ?? '0')
  if (!host || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid internal HTTP listener configuration')
  }
  return { token, host, port }
}

export const createExceptionHttpServer = (
  handle: (request: ExceptionRequest) => Promise<ExceptionResponse>,
  token: string,
) =>
  createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (request, response) => {
    const respond = (result: ExceptionResponse) => {
      response.writeHead(result.code, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(result.body))
    }
    const processRequest = async () => {
      if (!isExceptionAuthorized(request.headers.authorization, token)) {
        request.resume()
        respond({ code: 401, body: { error: 'Authentication required' } })
        return
      }
      let body: unknown
      if (request.method === 'POST' || request.method === 'DELETE') {
        if (
          request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
        ) {
          request.resume()
          respond(exceptionResponse(400, 'Expected a JSON array', {}, () => new Date()))
          return
        }
        const chunks: Buffer[] = []
        let length = 0
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          length += bytes.length
          if (length > 64 * 1024) {
            request.resume()
            respond(exceptionResponse(413, 'Exception request too large', {}, () => new Date()))
            return
          }
          chunks.push(bytes)
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
        } catch {
          respond(exceptionResponse(400, 'Invalid JSON body', {}, () => new Date()))
          return
        }
      }
      const result = await handle({
        method: request.method ?? '',
        pathname: (request.url ?? '').split('?')[0],
        authorization: request.headers.authorization,
        body,
      })
      respond(result)
    }
    void processRequest().catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })

export interface ExceptionServerRuntime {
  loadDatabase?: () => Promise<ExceptionServerDatabase>
}

interface ExceptionServerDatabase extends Database {
  end(): Promise<void>
  options?: { connectionTimeoutMillis?: number; query_timeout?: number }
}

export async function startExceptionServer(
  environment: Record<string, string | undefined> = process.env,
  runtime: ExceptionServerRuntime = {},
) {
  const configuration = parseExceptionServerConfiguration(environment)
  validateDatabaseUrl(environment.PG_URL)
  const database = await (
    runtime.loadDatabase ?? (async () => (await import('@ban/prisma-client')).pool)
  )()
  if (database.options) {
    database.options.connectionTimeoutMillis ??= 5000
    database.options.query_timeout ??= 10_000
  }
  const server = createExceptionHttpServer(
    createExceptionApi(createExceptionRepository(database), configuration.token),
    configuration.token,
  )
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject)
      server.listen(configuration.port, configuration.host, accept)
    })
  } catch (error) {
    await database.end()
    throw error
  }
  let stopping: Promise<void> | undefined
  return {
    server,
    close: () =>
      (stopping ??= (async () => {
        try {
          await new Promise<void>((accept, reject) =>
            server.close((error) => (error ? reject(error) : accept())),
          )
        } finally {
          await database.end()
        }
      })()),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void startExceptionServer()
    .then(({ server, close }) => {
      const address = server.address()
      if (address && typeof address === 'object') {
        console.info(`district-admin HTTP: http://${address.address}:${address.port}`)
      }
      const stop = () => {
        void close().catch(() => {
          process.exitCode = 1
        })
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    .catch(() => {
      console.error('district-admin HTTP: startup failed')
      process.exitCode = 1
    })
}
