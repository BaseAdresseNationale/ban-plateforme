import 'dotenv/config.js' // eslint-disable-line import/no-unassigned-import

import express, { type Request } from 'express'
import { logger } from '@ban/tools'

import { handleApiResponse, type ApiResponseWriter } from '../../helper/handleApiResponse.js'
import { getDataExportStatus } from '../data/exports/status.js'

const app = express.Router()

export const getExportReportRouteHandler = async (
  req: Pick<Request, 'params'>,
  res: ApiResponseWriter,
) => {
  const { token } = req.params

  if (typeof token !== 'string' || !token) {
    return handleApiResponse(res, 400, 'Missing export token', {})
  }

  try {
    const exportStatus = await getDataExportStatus(token)

    if (!exportStatus) {
      return handleApiResponse(res, 404, 'Export report not found', {})
    }

    return handleApiResponse(res, 200, 'Export report', exportStatus)
  } catch (error) {
    logger.error('[ban-core-api] Error retrieving export report', error)
    return handleApiResponse(res, 500, 'Internal server error', {})
  }
}

app.get('/exports/:token', getExportReportRouteHandler)

export default app
