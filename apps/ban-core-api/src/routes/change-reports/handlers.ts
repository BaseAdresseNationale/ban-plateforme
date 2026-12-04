import { randomUUID } from 'node:crypto'

import type { Request, Response } from 'express'

import {
  type ReportImportFormat,
  type ReportStatus,
  reportLimits,
  reportStatuses,
  reportSubmissionSchema,
  reportUuid,
} from '@ban/shared-lib'

import { reportError, reportPrincipal } from './auth.js'
import type { ReportRepository } from './types.js'

const success = (res: Response, status: number, message: string, response: unknown) =>
  res.status(status).json({ date: new Date().toISOString(), status: 'success', message, response })

const noQuery = (req: Request) => Object.keys(req.query).length === 0
const validId = (value: unknown) => reportUuid.safeParse(value).success

export const createReportHandlers = (repository: ReportRepository) => {
  const enqueue = async (res: Response, format: ReportImportFormat, payload: string) => {
    const job = await repository.createImport({
      id: randomUUID(),
      sourceId: reportPrincipal(res).sourceId,
      format,
      payload,
      receivedAt: new Date().toISOString(),
    })
    return success(res, 202, 'Report import accepted', {
      id: job.id,
      status: job.status,
      format: job.format,
    })
  }

  return {
    submit: async (req: Request, res: Response) => {
      if (!noQuery(req)) return reportError(res, 400, 'Unsupported query parameter')
      if (!req.is('application/json')) return reportError(res, 415, 'Expected application/json')
      const batch = Array.isArray(req.body) ? req.body : [req.body]
      if (!batch.length || batch.length > reportLimits.batch) {
        return reportError(res, 400, 'Expected between 1 and 1000 reports')
      }
      if (batch.some((item) => !reportSubmissionSchema.safeParse(item).success)) {
        return reportError(res, 400, 'Invalid report submission')
      }
      const payload = JSON.stringify(req.body)
      if (Buffer.byteLength(payload) > reportLimits.bytes) {
        return reportError(res, 413, 'Report import exceeds 20 MiB')
      }
      try {
        return await enqueue(res, 'json', payload)
      } catch {
        return reportError(res, 503, 'Report import could not be accepted')
      }
    },
    upload: async (req: Request, res: Response) => {
      if (!noQuery(req)) return reportError(res, 400, 'Unsupported query parameter')
      let format: ReportImportFormat
      let buffer: Buffer
      if (req.is('multipart/form-data')) {
        if (!req.file || !req.file.buffer) return reportError(res, 400, 'A file is required')
        const form = req.body as Record<string, unknown>
        if (Object.keys(form).some((key) => key !== 'format')) {
          return reportError(res, 400, 'Unsupported multipart field')
        }
        const supplied = form.format
        if (supplied !== undefined && supplied !== 'csv' && supplied !== 'ndjson') {
          return reportError(res, 400, 'Format must be csv or ndjson')
        }
        const filename = req.file.originalname.toLowerCase()
        const detected = filename.endsWith('.csv')
          ? 'csv'
          : filename.endsWith('.ndjson')
            ? 'ndjson'
            : undefined
        if (!supplied && !detected) return reportError(res, 415, 'Use a CSV or NDJSON file')
        format = (supplied ?? detected) as 'csv' | 'ndjson'
        buffer = req.file.buffer
      } else {
        if (req.is('text/csv')) format = 'csv'
        else if (req.is('application/x-ndjson') || req.is('application/ndjson')) format = 'ndjson'
        else return reportError(res, 415, 'Expected CSV, NDJSON or multipart/form-data')
        if (!Buffer.isBuffer(req.body)) return reportError(res, 400, 'A file body is required')
        buffer = req.body
      }
      if (!buffer.length) return reportError(res, 400, 'Empty report import')
      if (buffer.length > reportLimits.bytes)
        return reportError(res, 413, 'Report import exceeds 20 MiB')
      let payload: string
      try {
        payload = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        return reportError(res, 400, 'The report file must use UTF-8')
      }
      if (!payload.trim()) return reportError(res, 400, 'Empty report import')
      try {
        return await enqueue(res, format, payload)
      } catch {
        return reportError(res, 503, 'Report import could not be accepted')
      }
    },
    getImport: async (req: Request, res: Response) => {
      if (!validId(req.params.importId) || !noQuery(req)) {
        return reportError(res, 400, 'Invalid import identifier or query')
      }
      try {
        const job = await repository.getImport(
          String(req.params.importId).toLowerCase(),
          reportPrincipal(res).sourceId,
        )
        return job
          ? success(res, 200, 'Report import', job)
          : reportError(res, 404, 'Report import not found')
      } catch {
        return reportError(res, 503, 'Report import is unavailable')
      }
    },
    get: async (req: Request, res: Response) => {
      if (!validId(req.params.reportId) || !noQuery(req)) {
        return reportError(res, 400, 'Invalid report identifier or query')
      }
      try {
        const report = await repository.get(String(req.params.reportId).toLowerCase())
        return report
          ? success(res, 200, 'Change report', report)
          : reportError(res, 404, 'Change report not found')
      } catch {
        return reportError(res, 503, 'Change report is unavailable')
      }
    },
    list: async (req: Request, res: Response) => {
      if (
        Object.keys(req.query).some(
          (key) => !['commune_insee', 'status', 'limit', 'cursor'].includes(key),
        )
      ) {
        return reportError(res, 400, 'Unsupported query parameter')
      }
      const { commune_insee: communeInsee, status, cursor, limit = '50' } = req.query
      if (
        (communeInsee !== undefined &&
          (typeof communeInsee !== 'string' || !/^[0-9A-Z]{5}$/.test(communeInsee))) ||
        (status !== undefined &&
          (typeof status !== 'string' || !reportStatuses.includes(status as ReportStatus))) ||
        (cursor !== undefined && !validId(cursor)) ||
        typeof limit !== 'string' ||
        !/^[1-9]\d{0,2}$/.test(limit) ||
        Number(limit) > 100
      ) {
        return reportError(res, 400, 'Invalid report list filters')
      }
      try {
        const page = await repository.list({
          ...(communeInsee !== undefined ? { communeInsee: communeInsee as string } : {}),
          ...(status !== undefined ? { status: status as ReportStatus } : {}),
          ...(cursor !== undefined ? { cursor: String(cursor).toLowerCase() } : {}),
          limit: Number(limit),
        })
        return success(res, 200, 'Change reports', page)
      } catch {
        return reportError(res, 503, 'Change reports are unavailable')
      }
    },
  }
}
