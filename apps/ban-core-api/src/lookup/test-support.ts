import { EventEmitter } from 'node:events'

import type { Application, Request, Response } from 'express'

import type { JsonObject, LookupDocument, LookupKind } from '@ban/shared-lib'

export const ids = [
  '00000000-0000-4000-8000-000000096001',
  '00000000-0000-4000-8000-000000096002',
  '00000000-0000-4000-8000-000000096003',
]
const commune = {
  id: '96001',
  nom: 'Commune fictive',
  code: '96001',
  departement: { nom: 'Département fictif', code: '96' },
}
const position = { type: 'Point', coordinates: [2, 46] }
export const payloads: Record<LookupKind, JsonObject> = {
  district: {
    type: 'commune',
    id: '96001',
    banId: ids[0],
    codeCommune: '96001',
    nomCommune: 'Commune fictive',
    codesPostaux: ['96001'],
    nbNumeros: 1,
    nbNumerosCertifies: 1,
    nbVoies: 1,
    nbLieuxDits: 0,
    typeComposition: 'bal',
    voies: [
      {
        type: 'voie',
        id: '96001_a001',
        idVoie: '96001_a001',
        banId: ids[1],
        nomVoie: 'Voie fictive',
      },
    ],
  },
  toponym: {
    type: 'voie',
    id: '96001_a001',
    idVoie: '96001_a001',
    banId: ids[1],
    nomVoie: 'Voie fictive',
    nomVoieAlt: {},
    commune,
    numeros: [{ id: '96001_a001_00012', banId: ids[2], numero: 12, certifie: true, position }],
  },
  address: {
    type: 'numero',
    id: '96001_a001_00012',
    banId: ids[2],
    numero: 12,
    suffixe: null,
    certifie: true,
    parcelles: [],
    sources: ['bal'],
    position,
    positionType: 'entrée',
    positions: [{ position, positionType: 'entrée' }],
    voie: { id: '96001_a001', nomVoie: 'Voie fictive', nomVoieAlt: {} },
    commune,
    adressesOriginales: [{ id: ids[2] }],
  },
}
export const storedDocument = (
  kind: LookupKind = 'address',
  versionId = 'version-1',
): LookupDocument => ({
  _id: `${versionId}:${kind}`,
  schemaVersion: 1,
  districtId: ids[0],
  versionId,
  kind,
  banId: String(payloads[kind].banId),
  legacyDeprecatedId: String(payloads[kind].id),
  payload: structuredClone(payloads[kind]),
})

/** Express dispatch without sockets; real HTTP is covered by the explicit pipeline integration. */
export const request = <T = Record<string, unknown>>(
  app: Application,
  url: string,
  method = 'GET',
  body?: unknown,
) =>
  new Promise<{ status: number; body: T }>((done, reject) => {
    const req = Object.assign(new EventEmitter(), { url, method, headers: {}, body }) as Request
    const headers = new Map<string, string>()
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      removeHeader: (name: string) => headers.delete(name.toLowerCase()),
      end(this: Response, content?: string | Buffer) {
        const text = content?.toString()
        const isJson = headers.get('content-type')?.includes('application/json')
        done({
          status: this.statusCode,
          body: (text ? (isJson ? JSON.parse(text) : text) : {}) as T,
        })
      },
    }) as unknown as Response
    app(req, res, (error?: unknown) =>
      error ? reject(error) : done({ status: 404, body: {} as T }),
    )
  })
