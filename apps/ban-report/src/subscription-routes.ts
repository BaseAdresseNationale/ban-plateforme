import type { RequestHandler } from 'express'
import express from 'express'

import { UnsafeDestination } from './destinations.js'
import { envelope } from './legacy.js'
import type { Account, SubscriptionStore } from './subscriptions.js'
import { SubscriptionError, validOwner } from './subscriptions.js'

export function createSubscriptionRoutes(store: SubscriptionStore) {
  const router = express.Router()
  const authenticate: RequestHandler = (request, response, next) => {
    const id = request.get('x-ban-account-id'),
      role = request.get('x-ban-account-role')
    const sessionOwner = request.get('x-ban-session-owner')
    if (sessionOwner !== undefined) {
      try {
        const owner: unknown = JSON.parse(Buffer.from(sessionOwner, 'base64url').toString('utf8'))
        if (
          id ||
          role ||
          !owner ||
          typeof owner !== 'object' ||
          !('id' in owner) ||
          typeof owner.id !== 'string' ||
          !validOwner(owner.id)
        )
          throw new Error()
        const email = 'email' in owner ? owner.email : undefined
        if (
          request.method === 'POST' &&
          (typeof email !== 'string' || !email || email.length > 255)
        )
          throw new Error()
        response.locals.account = { id: owner.id, role: 'user', email, session: true }
      } catch {
        response.status(401).json(envelope(401, 'Utilisateur non identifié', {}))
        return
      }
      next()
      return
    }
    if (!id || !/^[A-Za-z0-9._:-]{1,128}$/.test(id) || !['user', 'admin'].includes(role ?? '')) {
      response.status(401).json(envelope(401, 'Utilisateur non identifié', {}))
      return
    }
    response.locals.account = { id, role: role as Account['role'] }
    next()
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
      authenticate,
      express.json({ limit: '128kb', strict: true }),
      async (request, response) => {
        try {
          const account = response.locals.account as Account
          const id = typeof request.params.id === 'string' ? request.params.id : ''
          if (
            path === '/subscription/:id' &&
            !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
          )
            throw new SubscriptionError(
              400,
              account.session ? "Identifiant d'abonnement invalide" : 'Identifiant invalide',
            )
          let payload: unknown,
            message = '',
            status = 200
          if (method === 'post') {
            const row = await store.create(account, request.body)
            payload = {
              id: row.id,
              subscriptionName: row.subscriptionName,
              webhookUrl: row.webhookUrl,
              isActive: row.isActive,
              createdAt: row.createdAt,
            }
            message = 'Abonnement créé avec succès'
            status = 201
          } else if (method === 'get' && path === '/subscribers') {
            if (
              request.query.createdBy !== undefined &&
              typeof request.query.createdBy !== 'string'
            )
              throw new SubscriptionError(400, 'Données invalides')
            const rows = await store.list(account, request.query.createdBy as string | undefined)
            payload = { subscriptions: rows, total: rows.length }
            message = 'Abonnements récupérés avec succès'
          } else if (method === 'get') {
            payload = await store.get(account, id)
            message = 'Abonnement trouvé'
          } else if (method === 'patch') {
            if (account.session && Object.keys(request.body ?? {}).length === 0)
              throw new SubscriptionError(400, 'Aucune donnée à modifier')
            payload = await store.patch(account, id, request.body)
            message = 'Abonnement modifié avec succès'
          } else {
            payload = (await store.remove(account, id)) ? {} : undefined
            message = 'Abonnement supprimé avec succès'
          }
          if (payload === undefined)
            throw new SubscriptionError(
              404,
              account.session && (method === 'patch' || method === 'delete')
                ? 'Abonnement non trouvé ou accès non autorisé'
                : 'Abonnement non trouvé',
            )
          response.status(status).json(envelope(status, message, payload))
        } catch (error) {
          const status =
            error instanceof SubscriptionError
              ? error.status
              : error instanceof UnsafeDestination
                ? 400
                : 500
          const message =
            error instanceof SubscriptionError
              ? error.message
              : status === 400
                ? 'Destination webhook refusée'
                : 'Erreur interne du serveur'
          response.status(status).json(envelope(status, message, {}))
        }
      },
    )
  }
  return router
}
