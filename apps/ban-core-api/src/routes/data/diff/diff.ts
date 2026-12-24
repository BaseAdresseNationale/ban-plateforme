import 'dotenv/config.js' // eslint-disable-line import/no-unassigned-import

import express from 'express'

import { logger } from '@ban/tools'

import { handleApiResponse } from '../../../helper/handleApiResponse.js'
import { enqueueDataExportRequest } from '../exports/enqueue.js'
import { exportFailure } from '../exports/failure.js'
import { getDiffExportRequestParams } from '../exports/request.js'
import { diffRequestConfigs as requestConfig } from './diff-config.js'

const app = express.Router()

app.get('/:dep', async (req, res) => {
  const parsedRequest = getDiffExportRequestParams(req, requestConfig)

  if (!parsedRequest.ok) {
    return handleApiResponse(res, parsedRequest.status, parsedRequest.message, {})
  }

  try {
    const exportRequest = await enqueueDataExportRequest('diff', parsedRequest.params)

    logger.info("[ban-core-api] Demande d'export differentiel envoyee")
    return handleApiResponse(res, 202, 'Export request accepted', exportRequest)
  } catch (error) {
    return exportFailure(res, error, 'diff')
  }
})

export default app
