import express from 'express'

import { envelope } from './legacy.js'
import type { ReportReader } from './reads.js'
import { legacyCog, readLimit } from './reads.js'

export function createReadRoutes(reader: ReportReader) {
  const router = express.Router()
  router.get('/communes/:cog/status', async (request, response) => {
    if (!legacyCog(request.params.cog)) {
      response.status(400).json(envelope(400, 'Code commune invalide (5 chiffres requis)', {}))
      return
    }
    let limit: number
    try {
      limit = readLimit(request.query.limit, 10, 100)
    } catch {
      response
        .status(400)
        .json(
          envelope(
            400,
            Number(request.query.limit) > 100
              ? 'Limite maximum : 100 révisions'
              : 'Limite invalide (1 à 100 révisions)',
            {},
          ),
        )
      return
    }
    try {
      const result = await reader.commune(request.params.cog, limit)
      if (!result) response.status(404).json(envelope(404, 'Commune non trouvée', {}))
      else response.status(200).json(envelope(200, 'Statut commune récupéré avec succès', result))
    } catch {
      response.status(500).json(envelope(500, 'Erreur interne du serveur', {}))
    }
  })
  for (const [path, maximum, read] of [
    ['/errors-summary', 500, reader.errors],
    ['/warnings-summary', 1000, reader.warnings],
  ] as const) {
    router.get(path, async (request, response) => {
      let limit: number
      try {
        limit = readLimit(request.query.limit, 50, maximum)
      } catch {
        response
          .status(400)
          .json(
            envelope(
              400,
              Number(request.query.limit) > maximum
                ? `Limite maximum : ${maximum} résultats`
                : `Limite invalide (1 à ${maximum} résultats)`,
              {},
            ),
          )
        return
      }
      try {
        const communes = await read(limit)
        response.status(200).json(
          envelope(200, 'Alertes récentes récupérées avec succès', {
            communes,
            total: communes.length,
          }),
        )
      } catch {
        response.status(500).json(envelope(500, 'Erreur interne du serveur', {}))
      }
    })
  }
  return router
}
