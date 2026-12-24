import express from 'express'

import { createDistrictReadHandlers } from './handlers.js'
import type { DistrictReadRepository } from './repository.js'

export function createDistrictReadRouter(repository: DistrictReadRepository) {
  const router = express.Router()
  const handlers = createDistrictReadHandlers(repository)
  router.get('/cog/:cog', handlers.byCog)
  router.get('/count/:districtID', handlers.counts)
  router.get('/:districtID', handlers.byId)
  return router
}
