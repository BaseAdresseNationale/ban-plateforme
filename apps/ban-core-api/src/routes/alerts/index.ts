import { randomUUID, timingSafeEqual } from 'node:crypto'

import type { ErrorRequestHandler } from 'express'
import express from 'express'

import { type ReportAccount, authenticateAccount, type createSessionReader } from './accounts.js'
import { mountStatusRoutes } from './statuts.js'

export interface AlertProxyOptions {
  baseUrl: string
  internalToken: string
  clientTokens: readonly string[]
  readSession?: ReturnType<typeof createSessionReader>
  accounts?: readonly ReportAccount[]
  otherInternalTokens?: readonly string[]
  fetch?: typeof globalThis.fetch
  now?: () => Date
}

export function createAlertProxy(options: AlertProxyOptions) {
  let base: URL
  try {
    base = new URL(options.baseUrl)
  } catch {
    throw new Error('Invalid report service URL')
  }
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    (base.protocol === 'http:' &&
      !['127.0.0.1', 'localhost', '[::1]', 'ban-report'].includes(base.hostname)) ||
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
  if (
    options.clientTokens.includes(options.internalToken) ||
    options.otherInternalTokens?.includes(options.internalToken)
  )
    throw new Error('Internal service tokens must be distinct from other credentials')
  if (
    options.clientTokens.some((token) =>
      authenticateAccount(`Token ${token}`, options.accounts ?? []),
    )
  )
    throw new Error('Technical accounts and legacy clients must use distinct tokens')
  const clientError = (header?: string) => {
    const [scheme, token] = header?.split(' ') ?? []
    if (!scheme) return 'Authentication required'
    if (scheme.toLowerCase() !== 'token') return 'Unsupported authentication scheme'
    if (!token) return 'Auth token required'
    const received = Buffer.from(token)
    const valid =
      header === `${scheme} ${token}` &&
      options.clientTokens.some((value) => {
        const expected = Buffer.from(value)
        return received.length === expected.length && timingSafeEqual(received, expected)
      })
    return valid ? undefined : 'Invalid token'
  }
  const transport = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  const router = express.Router()
  const failure = (_status: number, message: string) => ({
    date: now().toISOString(),
    status: 'error',
    message,
    response: {},
  })
  const internalRequest = async (
    path: string,
    init: RequestInit,
    maximum: number,
    timeoutMs = 5_000,
  ) => {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Token ${options.internalToken}`)
    const result = await transport(new URL(path, base), {
      ...init,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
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
        if (total > maximum) throw new Error('Report response too large')
        chunks.push(item.value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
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
    return { status: result.status, body: { ...body, date: body.date, response: body.response } }
  }

  router.post(
    '/revisions',
    express.json({ limit: '128kb', strict: true }),
    async (request, response) => {
      const error = clientError(request.get('authorization'))
      if (error) {
        response.status(401).json({ error })
        return
      }
      const key = request.get('idempotency-key')
      if (key !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
        response.status(400).json(failure(400, 'Données invalides'))
        return
      }
      try {
        const serialized = JSON.stringify(request.body)
        if (serialized !== undefined && Buffer.byteLength(serialized) > 128 * 1024) {
          response.status(413).json(failure(413, 'Données invalides'))
          return
        }
        const result = await internalRequest(
          '/internal/alerts/revisions',
          {
            method: 'POST',
            headers: {
              authorization: `Token ${options.internalToken}`,
              'content-type': 'application/json',
              'idempotency-key': key ?? randomUUID(),
            },
            body: serialized,
          },
          128 * 1024,
        )
        if (![201, 400, 409, 500].includes(result.status)) throw new Error('Report unavailable')
        const body = result.body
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
  for (const [path, success] of [
    ['/communes/:cog/status', 'Statut commune récupéré avec succès'],
    ['/errors-summary', 'Alertes récentes récupérées avec succès'],
    ['/warnings-summary', 'Alertes récentes récupérées avec succès'],
  ] as const) {
    router.get(path, async (request, response) => {
      if (request.query.limit !== undefined && typeof request.query.limit !== 'string') {
        response.status(400).json(failure(400, 'Données invalides'))
        return
      }
      const cog = 'cog' in request.params ? request.params.cog : ''
      if (path.includes(':cog') && !/^(?:\d{5}|2[AB]\d{3})$/.test(cog)) {
        response.status(400).json(failure(400, 'Code commune invalide (5 chiffres requis)'))
        return
      }
      const target = new URL(
        `/internal/alerts${path.replace(':cog', encodeURIComponent(cog))}`,
        base,
      )
      if (request.query.limit !== undefined) target.searchParams.set('limit', request.query.limit)
      try {
        const result = await internalRequest(
          target.pathname + target.search,
          { method: 'GET' },
          // Jusqu'à 6 octets JSON par caractère échappé, 20 000 caractères par message.
          (path === '/warnings-summary' ? 128 : path === '/errors-summary' ? 64 : 32) * 1024 * 1024,
        )
        if (![200, 400, 404, 500].includes(result.status)) throw new Error('Report unavailable')
        const payload = result.body.response
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
          throw new Error('Invalid report data')
        const message =
          result.status === 200
            ? success
            : result.status === 404
              ? 'Commune non trouvée'
              : result.status === 400 &&
                  'message' in result.body &&
                  typeof result.body.message === 'string' &&
                  (result.body.message === 'Code commune invalide (5 chiffres requis)' ||
                    /^Limite maximum : \d+ (?:révisions|résultats)$/.test(result.body.message) ||
                    /^Limite invalide \(1 à \d+ (?:révisions|résultats)\)$/.test(
                      result.body.message,
                    ))
                ? result.body.message
                : result.status === 400
                  ? 'Données invalides'
                  : 'Erreur interne du serveur'
        response.status(result.status).json({
          date: result.body.date,
          status: result.status === 200 ? 'success' : 'error',
          message,
          response: result.status === 200 ? payload : {},
        })
      } catch {
        response.status(500).json(failure(500, 'Erreur interne du serveur'))
      }
    })
  }
  for (const [method, path] of [
    ['post', '/subscribers'],
    ['get', '/subscribers'],
    ['get', '/subscription/:id'],
    ['patch', '/subscription/:id'],
    ['delete', '/subscription/:id'],
  ] as const) {
    router[method](
      path,
      async (request, response, next) => {
        const authorization = request.get('authorization')
        const session = request.get('x-ban-session')
        const error = clientError(authorization)
        if (!error) {
          if (!session) {
            response.status(401).json({ error: 'Session requise' })
            return
          }
          try {
            const owner = await options.readSession?.(session)
            if (!owner) {
              response.status(401).json({ error: 'Session inconnue, expirée ou inactive' })
              return
            }
            response.locals.owner = owner
          } catch {
            response.status(500).json({ error: 'Internal Server Error' })
            return
          }
        } else {
          const account = authenticateAccount(authorization, options.accounts ?? [])
          if (!account || session !== undefined) {
            response.status(401).json({ error })
            return
          }
          response.locals.reportAccount = account
        }
        next()
      },
      express.json({ limit: '128kb', strict: true }),
      async (request, response) => {
        const owner = response.locals.owner as { id: string; email: string } | undefined
        const account = response.locals.reportAccount as ReportAccount
        const context: Record<string, string> = owner
          ? {
              'x-ban-session-owner': Buffer.from(
                JSON.stringify({
                  id: owner.id,
                  email: method === 'post' ? owner.email : undefined,
                }),
              ).toString('base64url'),
            }
          : { 'x-ban-account-id': account.id, 'x-ban-account-role': account.role }
        if (
          !owner &&
          request.query.createdBy !== undefined &&
          typeof request.query.createdBy !== 'string'
        ) {
          response.status(400).json(failure(400, 'Données invalides'))
          return
        }
        const target = new URL(
          `/internal/alerts${path.replace(':id', encodeURIComponent(('id' in request.params ? request.params.id : '') ?? ''))}`,
          base,
        )
        if (!owner && typeof request.query.createdBy === 'string')
          target.searchParams.set('createdBy', request.query.createdBy)
        try {
          let bodyToSend: unknown = request.body
          if (owner && bodyToSend && typeof bodyToSend === 'object' && !Array.isArray(bodyToSend)) {
            const allowed = [
              'subscriptionName',
              'statusesToFollow',
              'districtsToFollow',
              method === 'post' ? 'webhookUrl' : 'isActive',
            ]
            bodyToSend = Object.fromEntries(
              Object.entries(bodyToSend).filter(([key]) => allowed.includes(key)),
            )
          }
          const result = await internalRequest(
            target.pathname + target.search,
            {
              method: method.toUpperCase(),
              headers: {
                'content-type': 'application/json',
                ...context,
              },
              ...(method === 'post' || method === 'patch'
                ? { body: JSON.stringify(bodyToSend) }
                : {}),
            },
            32 * 1024 * 1024,
          )
          if (![200, 201, 400, 401, 403, 404, 409, 500].includes(result.status))
            throw new Error('Report unavailable')
          const messages = [
            'Abonnement créé avec succès',
            'Abonnements récupérés avec succès',
            'Abonnement trouvé',
            'Abonnement modifié avec succès',
            'Abonnement supprimé avec succès',
            'Données invalides',
            'Identifiant invalide',
            "Identifiant d'abonnement invalide",
            'Aucune donnée à modifier',
            'Utilisateur non identifié',
            'Propriétaire non autorisé',
            'Abonnement non trouvé',
            'Abonnement non trouvé ou accès non autorisé',
            'URL webhook déjà utilisée',
            'Destination webhook refusée',
            'Erreur interne du serveur',
          ]
          const body = result.body as typeof result.body & { message?: unknown }
          if (typeof body.message !== 'string' || !messages.includes(body.message))
            throw new Error('Invalid report response')
          const payload =
            result.status < 300 ? selectSubscriptionResponse(body.response, method, path) : {}
          response.status(result.status).json({
            date: body.date,
            status: result.status < 300 ? 'success' : 'error',
            message: body.message,
            response: payload,
          })
        } catch {
          response.status(500).json(failure(500, 'Erreur interne du serveur'))
        }
      },
    )
  }
  mountStatusRoutes(router, internalRequest, now)
  const onBodyError: ErrorRequestHandler = (error, _request, response, _next) => {
    const status =
      error && typeof error === 'object' && 'status' in error && error.status === 413 ? 413 : 400
    response.status(status).json(failure(status, 'Données invalides'))
  }
  router.use(onBodyError)
  return router
}

function selectSubscriptionResponse(value: unknown, method: string, path: string): unknown {
  const object = (input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('Invalid subscription response')
    return input as Record<string, unknown>
  }
  const row = (input: unknown, creation = false) => {
    const source = object(input)
    if (
      typeof source.id !== 'string' ||
      typeof source.webhookUrl !== 'string' ||
      typeof source.isActive !== 'boolean'
    )
      throw new Error('Invalid subscription response')
    const fields = creation
      ? ['id', 'subscriptionName', 'webhookUrl', 'isActive', 'createdAt']
      : [
          'id',
          'subscriptionName',
          'webhookUrl',
          'districtsToFollow',
          'statusesToFollow',
          'isActive',
          'createdBy',
          'createdByEmail',
          'createdAt',
        ]
    return Object.fromEntries(fields.map((key) => [key, source[key]]))
  }
  if (method === 'delete') return {}
  if (method === 'get' && path === '/subscribers') {
    const list = object(value)
    if (!Array.isArray(list.subscriptions)) throw new Error('Invalid subscription list')
    return {
      subscriptions: list.subscriptions.map((item) => row(item)),
      total: list.subscriptions.length,
    }
  }
  return row(value, method === 'post')
}
