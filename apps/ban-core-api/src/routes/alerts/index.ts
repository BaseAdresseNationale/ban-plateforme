import { randomUUID, timingSafeEqual } from 'node:crypto'

import type { ErrorRequestHandler } from 'express'
import express from 'express'

export interface AlertProxyOptions {
  baseUrl: string
  internalToken: string
  clientTokens: readonly string[]
  fetch?: typeof globalThis.fetch
  now?: () => Date
}

export function createAlertProxy(options: AlertProxyOptions) {
  const base = new URL(options.baseUrl)
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/'
  )
    throw new Error('Invalid report service URL')
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.internalToken))
    throw new Error('Invalid report service token')
  if (options.clientTokens.some((token) => !/^[^\s]{36}$/.test(token)))
    throw new Error('Invalid client token configuration')
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  const router = express.Router()
  const failure = (_status: number, message: string) => ({
    date: now().toISOString(),
    status: 'error',
    message,
    response: {},
  })

  router.post(
    '/revisions',
    express.json({ limit: '128kb', strict: true }),
    async (request, response) => {
      const match = /^Token ([^\s]{36})$/i.exec(request.get('authorization') ?? '')
      if (
        !match ||
        !options.clientTokens.some((token) => {
          const left = Buffer.from(match[1]),
            right = Buffer.from(token)
          return left.length === right.length && timingSafeEqual(left, right)
        })
      ) {
        response.status(401).json({ error: 'Authentication required' })
        return
      }
      const key = request.get('idempotency-key')
      if (key !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
        response.status(400).json(failure(400, 'Données invalides'))
        return
      }
      try {
        const result = await transport(new URL('/internal/alerts/revisions', base), {
          method: 'POST',
          headers: {
            authorization: `Token ${options.internalToken}`,
            'content-type': 'application/json',
            'idempotency-key': key ?? randomUUID(),
          },
          body: JSON.stringify(request.body),
          redirect: 'error',
          signal: AbortSignal.timeout(5_000),
        })
        const chunks: Uint8Array[] = []
        let total = 0
        if (!result.body) throw new Error('Empty report response')
        const reader = result.body.getReader()
        try {
          for (;;) {
            const item = await reader.read()
            if (item.done) break
            total += item.value.byteLength
            if (total > 128 * 1024) throw new Error('Report response too large')
            chunks.push(item.value)
          }
        } finally {
          await reader.cancel().catch(() => {})
        }
        if (![201, 400, 409, 500].includes(result.status)) throw new Error('Report unavailable')
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (
          !body ||
          typeof body !== 'object' ||
          !('response' in body) ||
          !('date' in body) ||
          typeof body.date !== 'string' ||
          !Number.isFinite(Date.parse(body.date))
        )
          throw new Error('Invalid report response')
        if (result.status === 201) {
          const receipt = body.response
          if (
            !receipt ||
            typeof receipt !== 'object' ||
            !('id' in receipt) ||
            typeof receipt.id !== 'string' ||
            !('revisionId' in receipt) ||
            typeof receipt.revisionId !== 'string' ||
            !('status' in receipt) ||
            !['success', 'warning', 'error', 'info'].includes(String(receipt.status))
          )
            throw new Error('Invalid receipt')
          response.status(201).json({
            date: body.date,
            status: 'success',
            message: 'Révision enregistrée avec succès',
            response: { id: receipt.id, revisionId: receipt.revisionId, status: receipt.status },
          })
        } else {
          const messages: Record<number, string> = {
            400: 'Données invalides',
            409: 'Identifiant de requête déjà utilisé',
            500: 'Erreur interne du serveur',
          }
          response.status(result.status).json({
            date: body.date,
            status: 'error',
            message: messages[result.status],
            response: {},
          })
        }
      } catch {
        response.status(500).json(failure(500, 'Erreur interne du serveur'))
      }
    },
  )
  const onBodyError: ErrorRequestHandler = (error, _request, response, _next) => {
    const status =
      error && typeof error === 'object' && 'status' in error && error.status === 413 ? 413 : 400
    response.status(status).json(failure(status, 'Données invalides'))
  }
  router.use(onBodyError)
  return router
}
