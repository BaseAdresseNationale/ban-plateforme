import { nanoid } from 'nanoid'

import { pgPool } from '@ban/api'
import { normalizeExportSelection } from '@ban/tools'

import {
  BrokerUnavailable,
  brokerAvailable,
  publishRabbitMqMessage,
} from '../../../rabbitmq.broker.js'
import { publications } from '../../../rabbitmq.config.js'

export type DataExportType = 'full' | 'diff'

export type DataExportRequestParams = {
  dataTypes: string[]
  departements: string[]
  address_ids: string[] | null
  common_toponym_ids: string[] | null
  district_ids: string[] | null
  at?: string | null
  from?: string | null
  to?: string | null
}

export type DataExportRequestMessage = {
  token: string
  exportType: DataExportType
  params: DataExportRequestParams
}

const insertPendingExportStatus = async (message: DataExportRequestMessage) => {
  const now = new Date()

  await pgPool.query(
    `
      INSERT INTO ban.job_status (
        id,
        status,
        "dataType",
        "jobType",
        message,
        report,
        "createdAt",
        "updatedAt"
      )
      VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
    `,
    [
      message.token,
      'pending',
      'export',
      message.exportType,
      'Export request accepted',
      JSON.stringify({ params: message.params }),
      now,
      now,
    ],
  )
}

const markExportStatusAsError = async (token: string) => {
  await pgPool.query(
    `
      UPDATE ban.job_status
      SET
        status = $2,
        message = $3,
        "updatedAt" = $4
      WHERE id = $1 AND status = 'pending'
    `,
    [token, 'error', 'RabbitMQ unavailable', new Date()],
  )
}

export const enqueueDataExportRequest = async (
  exportType: DataExportType,
  params: DataExportRequestParams,
) => {
  const message = {
    token: nanoid(),
    exportType,
    params: normalizeExportSelection(exportType, params),
  } satisfies DataExportRequestMessage

  if (!brokerAvailable()) throw new BrokerUnavailable()
  await insertPendingExportStatus(message)

  try {
    await publishRabbitMqMessage(publications.exportRequested, message)
  } catch (error) {
    if (error instanceof BrokerUnavailable) error.exportToken = message.token
    // A lost confirmation may race a consumer already processing the request.
    try {
      await markExportStatusAsError(message.token)
    } catch {
      console.error('[ban-core-api] Export status update unavailable')
    }
    throw error
  }

  return {
    token: message.token,
    exportType: message.exportType,
    status: 'pending' as const,
  }
}
