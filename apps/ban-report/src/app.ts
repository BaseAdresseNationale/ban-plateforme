import type { ErrorRequestHandler } from 'express'
import express from 'express'

import { authorized, validInternalToken } from './auth.js'
import type { CommuneStatusService } from './commune-status.js'
import { EventConflict, InvalidEvent, parseIncomingEvent } from './event.js'
import { envelope, legacyRevisionEvent } from './legacy.js'
import { createReadRoutes } from './read-routes.js'
import type { ReportReader } from './reads.js'
import type { EventWriter } from './repository.js'
import { createStatusRoutes } from './status-routes.js'
import { createSubscriptionRoutes } from './subscription-routes.js'
import type { SubscriptionStore } from './subscriptions.js'

export function createReportApp(
  writer: EventWriter,
  token: string,
  reader?: ReportReader,
  options: { subscriptions?: SubscriptionStore; statuses?: CommuneStatusService } = {},
) {
  if (!validInternalToken(token)) throw new Error('Invalid internal token configuration')
  const app = express()
  app.disable('x-powered-by')
  app.use('/internal', (request, response, next) => {
    if (!authorized(request.get('authorization'), token)) {
      response.status(401).json({ error: 'Authentication required' })
      return
    }
    next()
  })
  app.post(
    '/internal/events',
    express.json({ limit: '128kb', strict: true }),
    async (request, response) => {
      try {
        const event = parseIncomingEvent(request.body)
        const stored = await writer.append(event)
        response
          .status(201)
          .json({ id: stored.id, revisionId: event.revisionId, status: event.severity })
      } catch (error) {
        if (error instanceof InvalidEvent) response.status(400).json({ error: 'Invalid event' })
        else if (error instanceof EventConflict)
          response.status(409).json({ error: 'Event identity conflict' })
        else response.status(503).json({ error: 'Event storage unavailable' })
      }
    },
  )
  app.post(
    '/internal/alerts/revisions',
    express.json({ limit: '128kb', strict: true }),
    async (request, response) => {
      try {
        const event = legacyRevisionEvent(request.body, request.get('idempotency-key'), new Date())
        const stored = await writer.append(event, { generatedOccurredAt: true })
        response.status(201).json(
          envelope(201, 'Révision enregistrée avec succès', {
            id: stored.id,
            revisionId: event.revisionId,
            status: event.severity,
          }),
        )
      } catch (error) {
        if (error instanceof InvalidEvent)
          response.status(400).json(envelope(400, 'Données invalides', {}))
        else if (error instanceof EventConflict)
          response.status(409).json(envelope(409, 'Identifiant de requête déjà utilisé', {}))
        else response.status(500).json(envelope(500, 'Erreur interne du serveur', {}))
      }
    },
  )
  if (options.subscriptions)
    app.use('/internal/alerts', createSubscriptionRoutes(options.subscriptions))
  if (reader) app.use('/internal/alerts', createReadRoutes(reader))
  if (options.statuses) app.use('/internal/alerts', createStatusRoutes(options.statuses))
  const onBodyError: ErrorRequestHandler = (error, _request, response, _next) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 400
    response.status(status === 413 ? 413 : 400).json({ error: 'Invalid event body' })
  }
  app.use(onBodyError)
  return app
}
