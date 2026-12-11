import express from 'express'

import type { CommuneStatusService } from './commune-status.js'
import { InvalidStatusRequest, requestedCogs } from './commune-status.js'
import { envelope } from './legacy.js'

export function createStatusRoutes(read: CommuneStatusService) {
  const router = express.Router()
  for (const method of ['get', 'post'] as const) {
    router[method](
      '/statuts-communes',
      ...(method === 'post' ? [express.json({ limit: '128kb', strict: true })] : []),
      async (request, response) => {
        try {
          const cogs = requestedCogs(
            request.query.cogs,
            method === 'post' ? (request.body ?? null) : undefined,
          )
          const statuts = await read(cogs)
          response.status(200).json(envelope(200, 'Statuts BAL récupérés', { statuts }))
        } catch (error) {
          if (error instanceof InvalidStatusRequest)
            response.status(400).json(envelope(400, error.message, {}))
          else response.status(500).json(envelope(500, 'Erreur interne du serveur', {}))
        }
      },
    )
  }
  return router
}
