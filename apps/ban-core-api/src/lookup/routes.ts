import type { ErrorRequestHandler } from 'express'
import express from 'express'

import type { LookupReader } from './repository.js'

export const validLookupId = (id: unknown): id is string => {
  if (typeof id !== 'string') return false
  const characters = [...id]
  return (
    characters.length > 0 &&
    characters.length <= 512 &&
    !characters.some((character) => {
      const code = character.charCodeAt(0)
      return code < 32 || code === 127
    })
  )
}

export const createLookupRoutes = (read: LookupReader) => {
  const router = express.Router()
  router.get('/', (_request, response) =>
    response.status(400).json({ code: 400, message: 'Identifiant requis' }),
  )
  router.get('/:id', async (request, response) => {
    const rawQuery = (request.originalUrl || request.url).split('?').slice(1).join('?')
    if (!validLookupId(request.params.id) || rawQuery.length !== 0)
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
