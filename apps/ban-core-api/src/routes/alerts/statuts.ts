import type { Router } from 'express'
import express from 'express'

interface InternalResult {
  status: number
  body: object & { date: string; response: unknown }
}
export type StatusTransport = (
  path: string,
  init: RequestInit,
  maximum: number,
  timeoutMs?: number,
) => Promise<InternalResult>

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const labels = new Map([
  ['success', new Set(['Valide'])],
  ['warning', new Set(['Avertissement', 'En cours', 'Aucune révision'])],
  ['error', new Set(['Erreur'])],
])
const messages = new Set([
  'Paramètre "cogs" requis (ex. cogs=75056,13001)',
  'Aucun code commune valide (5 chiffres) dans "cogs"',
  'Body invalide : fournir "cogs" (tableau) ou "communes" (tableau d’objets avec "cog")',
  'Maximum 1000 communes par requête',
])

// La façade ne transmet que le contrat HTTP, jamais les champs internes du microservice.
export function mountStatusRoutes(router: Router, send: StatusTransport, now: () => Date) {
  for (const method of ['get', 'post'] as const) {
    router[method](
      '/statuts-communes',
      ...(method === 'post' ? [express.json({ limit: '128kb', strict: true })] : []),
      async (request, response) => {
        const failure = (status: number, message: string, date = now().toISOString()) =>
          response.status(status).json({ date, status: 'error', message, response: {} })
        if (method === 'get' && typeof request.query.cogs !== 'string') {
          failure(400, 'Paramètre "cogs" requis (ex. cogs=75056,13001)')
          return
        }
        const path = '/internal/alerts/statuts-communes'
        try {
          const result = await send(
            method === 'get'
              ? `${path}?${new URLSearchParams({ cogs: String(request.query.cogs) })}`
              : path,
            method === 'get'
              ? { method: 'GET' }
              : {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(request.body ?? null),
                },
            4 * 1024 * 1024,
            20_000,
          )
          if (result.status !== 200) {
            const message =
              'message' in result.body && typeof result.body.message === 'string'
                ? result.body.message
                : ''
            if (result.status === 400 && messages.has(message))
              failure(400, message, result.body.date)
            else failure(500, 'Erreur interne du serveur', result.body.date)
            return
          }
          const payload = result.body.response
          if (!record(payload) || !Array.isArray(payload.statuts) || payload.statuts.length > 1000)
            throw new Error('Invalid status response')
          const statuts = payload.statuts.map((row: unknown) => {
            if (
              !record(row) ||
              typeof row.cog !== 'string' ||
              row.cog.length !== 5 ||
              !['success', 'warning', 'error'].includes(String(row.status)) ||
              typeof row.label !== 'string' ||
              !labels.get(String(row.status))?.has(row.label)
            )
              throw new Error('Invalid status row')
            const clean: Record<string, unknown> = {
              cog: row.cog,
              status: row.status,
              label: row.label,
            }
            for (const key of ['nomCommune', 'dateRevision', 'idRevision']) {
              if (!(key in row)) continue
              if (row[key] !== null && typeof row[key] !== 'string')
                throw new Error('Invalid status info')
              clean[key] = row[key]
            }
            for (const key of ['nbVoies', 'nbNumeros', 'nbLieuxDits', 'nbNumerosCertifies']) {
              if (!(key in row)) continue
              if (!Number.isSafeInteger(row[key]) || Number(row[key]) < 0)
                throw new Error('Invalid status count')
              clean[key] = row[key]
            }
            if ('tauxCertifies' in row) {
              if (
                row.tauxCertifies !== null &&
                (typeof row.tauxCertifies !== 'number' || !Number.isFinite(row.tauxCertifies))
              )
                throw new Error('Invalid certification ratio')
              clean.tauxCertifies = row.tauxCertifies
            }
            return clean
          })
          response.status(200).json({
            date: result.body.date,
            status: 'success',
            message: 'Statuts BAL récupérés',
            response: { statuts },
          })
        } catch {
          failure(500, 'Erreur interne du serveur')
        }
      },
    )
  }
}
