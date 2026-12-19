/** Explicit real HTTP integration. Mongo and legacy routers are injected synthetic adapters here.
 * The combined pipeline test separately covers real Mongo/PostGIS/RabbitMQ and enrichers.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

import express from 'express'
import type { Db } from 'mongodb'

import { startCoreApi } from '../src/index.js'
import { publications as balPublications } from '../src/rabbitmq.config.js'
import { createBalRouter } from '../src/routes/bal/index.js'
import { storedDocument } from '../src/lookup/test-support.js'

const enabled = process.env.RUN_LOOKUP_HTTP_TESTS === '1'
const documents = ['district', 'toponym', 'address'].map((kind) =>
  storedDocument(kind as 'district' | 'toponym' | 'address'),
)
const aliases = documents.flatMap((document) =>
  [document.banId, document.legacyDeprecatedId].map((alias) => ({
    _id: `alias-${document._id}-${alias}`,
    alias,
    districtId: document.districtId,
    versionId: document.versionId,
    documentId: document._id,
    kind: document.kind,
  })),
)
let fail = false
let mongoClosed = 0,
  legacyClosed = 0
const db = {
  collection(name: string) {
    return {
      find({ alias }: { alias: string }) {
        if (fail) throw new Error('private fixture Mongo failure')
        return {
          limit() {
            return { toArray: async () => aliases.filter((item) => item.alias === alias) }
          },
        }
      },
      async findOne(filter: { _id: string; versionId?: string }) {
        if (name === 'lookupManifests')
          return {
            _id: documents[0].districtId,
            schemaVersion: 1,
            versionId: 'version-1',
            sourceId: 'synthetic',
            generation: 1,
            administrativeRevision: 1,
            publishedAt: new Date(),
            documentCount: 3,
          }
        if (name === 'lookupDocuments')
          return (
            documents.find(
              (document) => document._id === filter._id && document.versionId === filter.versionId,
            ) ?? null
          )
        throw new Error('Unexpected non-lookup collection')
      },
    }
  },
} as unknown as Db
let runtime: Awaited<ReturnType<typeof startCoreApi>> | undefined
let directory: string | undefined
let base = ''
const publications: unknown[] = []

describe('real loopback HTTP with synthetic read adapters', { skip: !enabled }, () => {
  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'ban-lookup-http-'))
    const dataRoutes = express.Router()
    dataRoutes.get('/full/96', (_req, res) => res.status(202).json({ source: 'existing-full' }))
    const reportRoutes = express.Router()
    reportRoutes.get('/exports/fictive', (_req, res) => res.json({ source: 'existing-reports' }))
    runtime = await startCoreApi({
      env: {
        MONGO_URI: 'mongodb://127.0.0.1:1',
        MONGO_DB: 'synthetic_lookup',
        BAN_CORE_API_HOST: '127.0.0.1',
        BAN_CORE_API_PORT: '0',
      },
      connectMongo: async () => ({
        db,
        close: async () => {
          mongoClosed++
        },
      }),
      loadLegacy: async (uploadDirectory) => ({
        dataRoutes,
        reportRoutes,
        balRoutes: createBalRouter(uploadDirectory, async (...input) => {
          publications.push(input)
        }),
        close: async () => {
          legacyClosed++
        },
      }),
      report: () => {},
      uploadDirectory: directory,
    })
    const address = runtime.server.address()
    assert.ok(address && typeof address !== 'string')
    assert.equal(address.address, '127.0.0.1')
    base = `http://127.0.0.1:${address.port}`
  })
  after(async () => {
    await runtime?.stop()
    if (directory) await rm(directory, { recursive: true, force: true })
  })
  it('serves all three complete V1 representations through the actual API startup and HTTP listener', async () => {
    for (const document of documents) {
      for (const id of [document.banId, document.legacyDeprecatedId]) {
        const response = await fetch(`${base}/api/lookup/v1/${encodeURIComponent(id)}`)
        assert.equal(response.status, 200)
        assert.deepEqual(await response.json(), document.payload)
      }
    }
  })
  it('preserves actual BAL, export and report route mounts beside lookup', async () => {
    assert.equal((await fetch(`${base}/api/data/full/96`)).status, 202)
    assert.equal((await fetch(`${base}/api/reports/exports/fictive`)).status, 200)
    const response = await fetch(`${base}/bal/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'commune_insee;numero\n96001;12',
    })
    assert.equal(response.status, 202)
    assert.deepEqual(await response.json(), { status: 'queued', source: 'text' })
    assert.equal(publications.length, 1)
    assert.equal((publications[0] as unknown[])[0], balPublications.balUploaded)
    for (const route of ['/upload-bal', '/send-bal']) {
      const removed = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'fictive;csv',
      })
      assert.equal(removed.status, 404)
    }
    assert.equal(publications.length, 1)
  })
  it('returns documented HTTP errors and masks an underlying Mongo diagnostic', async () => {
    assert.equal((await fetch(`${base}/api/lookup/v1/unknown`)).status, 404)
    assert.equal((await fetch(`${base}/api/lookup/v1/96001?latest=true`)).status, 400)
    assert.equal((await fetch(`${base}/api/lookup/v1/%FF`)).status, 400)
    fail = true
    try {
      const response = await fetch(`${base}/api/lookup/v1/96001`)
      assert.equal(response.status, 503)
      assert.deepEqual(await response.json(), {
        code: 503,
        message: 'Lookup temporairement indisponible',
      })
    } finally {
      fail = false
    }
  })
  it('closes owned runtime resources once even with concurrent stop calls', async () => {
    assert.ok(runtime)
    await Promise.all([runtime.stop(), runtime.stop()])
    assert.equal(mongoClosed, 1)
    assert.equal(legacyClosed, 1)
  })
})
