import type { ErrorRequestHandler } from 'express'
import express from 'express'

import type { LookupReader } from './repository.js'

export const validLookupId = (id: unknown): id is string =>
  typeof id === 'string' && [...id].length > 0 && [...id].length <= 512 && !/\p{Cc}/u.test(id)

export const createLookupRoutes = (read: LookupReader) => {
  const router = express.Router()
  router.get('/', (_request, response) =>
    response.status(400).json({ code: 400, message: 'Identifiant requis' }),
  )
  router.get('/:id', async (request, response) => {
    if (!validLookupId(request.params.id) || Object.keys(request.query).length !== 0)
      return response.status(400).json({ code: 400, message: 'Paramètres de lookup invalides' })
    try {
      const payload = await read(request.params.id)
      if (payload === null)
        return response.status(404).json({ code: 404, message: 'Objet BAN introuvable' })
      return response.status(200).json(payload)
    } catch {
      return response.status(503).json({ code: 503, message: 'Lookup temporairement indisponible' })
    }
  })
  const invalidEncoding: ErrorRequestHandler = (error, _request, response, next) => {
    if (!(error instanceof URIError)) return next(error)
    response.status(400).json({ code: 400, message: 'Paramètres de lookup invalides' })
  }
  router.use(invalidEncoding)
  return router
}
