import type { DistrictReadRepository } from './repository.js'

interface DistrictRequest {
  params: Record<string, unknown>
}

export interface DistrictResponse {
  status(code: number): DistrictResponse
  json(body: unknown): void
}

export function createDistrictReadHandlers(
  repository: DistrictReadRepository,
  now: () => Date = () => new Date(),
) {
  const respond = (
    res: DistrictResponse,
    code: number,
    message: string,
    response: unknown = {},
  ) => {
    res.status(code).json({
      date: now(),
      status: code >= 200 && code < 300 ? 'success' : 'error',
      message,
      response,
    })
  }
  return {
    async byId(req: DistrictRequest, res: DistrictResponse) {
      const id = req.params.districtID
      if (!id) return respond(res, 400, 'Wrong request format')
      // Le cast UUID paramétré conserve les syntaxes PostgreSQL historiques, sans SQL dynamique.
      if (typeof id !== 'string') {
        return respond(res, 500, 'Internal server error')
      }
      try {
        const district = await repository.findById(id)
        if (!district) return respond(res, 404, 'Request ID unknown')
        respond(res, 200, 'District successfully retrieved', district)
      } catch {
        respond(res, 500, 'Internal server error')
      }
    },
    async byCog(req: DistrictRequest, res: DistrictResponse) {
      const cog = req.params.cog
      if (!cog) return respond(res, 400, 'Wrong request format')
      if (typeof cog !== 'string') return respond(res, 404, 'Request ID unknown')
      try {
        const districts = await repository.findByCog(cog)
        if (districts.length === 0) return respond(res, 404, 'Request ID unknown')
        respond(res, 200, 'Districts successfully retrieved', districts)
      } catch {
        respond(res, 500, 'Internal server error')
      }
    },
    async counts(req: DistrictRequest, res: DistrictResponse) {
      const id = req.params.districtID
      if (!id) return respond(res, 400, 'Wrong request format')
      if (typeof id !== 'string') return respond(res, 500, 'Internal server error')
      try {
        const counts = await repository.findCounts(id)
        if (!counts) return respond(res, 404, 'Request ID unknown')
        respond(res, 200, 'District counts successfully retrieved', counts)
      } catch {
        respond(res, 500, 'Internal server error')
      }
    },
  }
}
