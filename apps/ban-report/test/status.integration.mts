// Contrat transversal : publication Mongo, historique PostgreSQL, Dépôt et façades HTTP réels.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

import express from 'express'
import { MongoClient } from 'mongodb'
import { Pool } from 'pg'

import { createAlertProxy } from '../../ban-core-api/src/routes/alerts/index.js'
import { createReportApp } from '../src/app.js'
import { createReportReader } from '../src/reads.js'
import { createEventRepository } from '../src/repository.js'
import { createStatusDatabase } from '../src/status-database.js'
import { createStatusRuntime } from '../src/status-runtime.js'

if (process.env.RUN_BAN_REPORT_STATUS_INTEGRATION_TESTS !== '1')
  throw new Error('Explicit status integration activation required')
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  }).trim()
if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith('unix://'))
  throw new Error('Remote Docker forbidden')
const context = JSON.parse(docker('context', 'inspect'))
assert.ok(context[0].Endpoints.docker.Host.startsWith('unix://'), 'Local Docker required')
const runId = `report-status-${randomUUID()}`
console.info(`Ressources dédiées : ${runId} (label ban.test)`)
const containers: string[] = []
const servers: ReturnType<ReturnType<typeof express>['listen']>[] = []
const token = 'fictional-internal-token-000000000000'
let database: Pool | undefined
let mongo: MongoClient | undefined
let runtime: ReturnType<typeof createStatusRuntime> | undefined

function container(name: string, image: string, args: string[], port: string, storage: string) {
  docker('image', 'inspect', image)
  const id = docker(
    'run',
    '--detach',
    '--pull=never',
    '--name',
    `${runId}-${name}`,
    '--label',
    `ban.test=${runId}`,
    '--tmpfs',
    storage,
    '--publish',
    `127.0.0.1::${port}`,
    ...args,
    image,
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  containers.push(id)
  const info = JSON.parse(docker('inspect', id))[0]
  assert.equal(info.Config.Labels['ban.test'], runId)
  assert.ok(info.Mounts.every((mount: { Type: string }) => mount.Type === 'tmpfs'))
  const binding = info.NetworkSettings.Ports[`${port}/tcp`][0]
  assert.equal(binding.HostIp, '127.0.0.1')
  return { id, port: Number(binding.HostPort) }
}
async function until(check: () => Promise<void>) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      await check()
      return
    } catch {
      await delay(100)
    }
  }
  throw new Error('Dedicated resource readiness deadline exceeded')
}
async function listen(app: ReturnType<typeof express>) {
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const active = app.listen(0, '127.0.0.1', () => resolve(active))
    active.once('error', reject)
  })
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const districtId = '00000000-0000-4000-8000-000000000001'
function published(versionId: string, revision: string) {
  const documentId = `${versionId}:district-fictional`
  return {
    alias: {
      _id: `${versionId}:alias-fictional`,
      alias: '2A999',
      districtId,
      versionId,
      documentId,
      kind: 'district',
    },
    manifest: {
      _id: districtId,
      schemaVersion: 1,
      versionId,
      sourceId: revision,
      generation: 1,
      administrativeRevision: 1,
      publishedAt: new Date('2026-01-01'),
      documentCount: 1,
    },
    document: {
      _id: documentId,
      schemaVersion: 1,
      districtId,
      versionId,
      kind: 'district',
      banId: districtId,
      legacyDeprecatedId: '2a999',
      payload: {
        id: '2A999',
        type: 'commune',
        codeCommune: '2A999',
        banId: districtId,
        nomCommune: 'Commune fictive',
        codesPostaux: ['00001'],
        nbVoies: 1,
        nbNumeros: 2,
        nbLieuxDits: 0,
        nbNumerosCertifies: 1,
        typeComposition: 'bal',
        idRevision: revision,
        dateRevision: '2026-01-01T00:00:00Z',
        composedAt: '2026-01-01T00:00:00Z',
        config: {},
        withBanId: true,
        voies: [
          {
            id: '2a999_a001',
            idVoie: '2a999_a001',
            banId: '00000000-0000-4000-8000-000000000002',
            type: 'voie',
            nomVoie: 'Voie fictive',
            nbNumeros: 2,
            nbNumerosCertifies: 1,
          },
        ],
      },
    },
  }
}
try {
  const pg = container(
    'pg',
    'postgres:17-alpine',
    [
      '--env',
      'POSTGRES_DB=ban_report_status_test',
      '--env',
      'POSTGRES_USER=status_test',
      '--env',
      'POSTGRES_PASSWORD=fictional-password',
    ],
    '5432',
    '/var/lib/postgresql/data',
  )
  const mongodb = container(
    'mongo',
    'mongo:6',
    [
      '--tmpfs',
      '/data/configdb',
      '--env',
      'MONGO_INITDB_ROOT_USERNAME=status_seed',
      '--env',
      'MONGO_INITDB_ROOT_PASSWORD=fictional-root',
    ],
    '27017',
    '/data/db',
  )
  database = new Pool({
    host: '127.0.0.1',
    port: pg.port,
    user: 'status_test',
    password: 'fictional-password',
    database: 'ban_report_status_test',
    connectionTimeoutMillis: 1000,
  })
  const db = database
  await until(async () => {
    await db.query('SELECT 1')
  })
  assert.equal(
    (await db.query('SELECT current_database() AS name')).rows[0].name,
    'ban_report_status_test',
  )
  await db.query(`CREATE SCHEMA ban;
    CREATE TYPE ban.enum_revisions_status AS ENUM ('success','error','warning','info');
    CREATE TABLE ban.revisions (id uuid PRIMARY KEY, "revisionId" varchar(255) NOT NULL,
      cog varchar(5) NOT NULL, "districtId" uuid, "districtName" varchar(100),
      status ban.enum_revisions_status NOT NULL, message text, "createdAt" timestamptz NOT NULL)`)
  await db.query(
    `INSERT INTO ban.revisions VALUES ($1,'current-fictional','2A999',NULL,'Commune fictive','success',NULL,now())`,
    [randomUUID()],
  )
  const bounded = createStatusDatabase(db, new AbortController().signal)
  const settings = await bounded.query(
    "SELECT current_setting('transaction_read_only') AS readonly, current_setting('statement_timeout') AS timeout",
  )
  assert.deepEqual(settings.rows[0], { readonly: 'on', timeout: '3s' })
  await assert.rejects(bounded.query('SELECT pg_sleep(4)'), /statement timeout/)
  const interrupted = new AbortController()
  const pending = createStatusDatabase(db, interrupted.signal).query('SELECT pg_sleep(2)')
  const rejection = assert.rejects(pending, /deadline/)
  await until(async () => {
    const waiting = await db.query(
      "SELECT 1 FROM pg_stat_activity WHERE query='SELECT pg_sleep(2)' AND state='active'",
    )
    assert.ok(waiting.rowCount)
  })
  interrupted.abort()
  await rejection
  assert.equal(db.idleCount, db.totalCount, 'No stalled status connection left in the pool')
  assert.equal((await db.query('SELECT 1 AS ok')).rows[0].ok, 1)
  const uri = `mongodb://status_seed:fictional-root@127.0.0.1:${mongodb.port}/?authSource=admin`
  mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 1000 })
  await until(async () => {
    await mongo?.connect()
  })
  const lookup = mongo.db('ban_report_status_test')
  assert.equal(lookup.databaseName, 'ban_report_status_test')
  const aliases = lookup.collection<{ _id: string }>('lookupAliases')
  const manifests = lookup.collection<{ _id: string }>('lookupManifests')
  const documents = lookup.collection<{ _id: string }>('lookupDocuments')
  const first = published('published-old', 'old-fictional')
  await aliases.insertOne(first.alias)
  await manifests.insertOne(first.manifest)
  await documents.insertOne(first.document)
  // Le lecteur utilise un rôle Mongo sans aucun droit d’écriture.
  await lookup.command({
    createRole: 'status_readonly',
    privileges: [
      ...['lookupAliases', 'lookupManifests', 'lookupDocuments'].map((collection) => ({
        resource: { db: lookup.databaseName, collection },
        actions: ['find'],
      })),
    ],
    roles: [],
  })
  await lookup.command({
    createUser: 'status_readonly',
    pwd: 'fictional-readonly',
    roles: ['status_readonly'],
  })
  const readonly = new MongoClient(
    `mongodb://status_readonly:fictional-readonly@127.0.0.1:${mongodb.port}/ban_report_status_test`,
  )
  try {
    await assert.rejects(
      readonly.db('ban_report_status_test').collection('lookupManifests').deleteMany({}),
      /not authorized/,
    )
  } finally {
    await readonly.close()
  }
  let depotMode: 'current' | 'empty' | 'malformed' | 'mixed' | 'offline' = 'current'
  const depot = express()
  depot.get('/current-revisions', (_request, response) => {
    if (depotMode === 'offline') response.status(503).json({ private: 'do-not-expose' })
    else if (depotMode === 'mixed')
      response.json([
        { codeCommune: '2B999', id: 'another' },
        { codeCommune: ' 2A999 ', id: 'current-fictional' },
      ])
    else if (depotMode === 'malformed') response.json([{ codeCommune: '2A999', id: null }])
    else
      response.json(
        depotMode === 'empty'
          ? []
          : [
              {
                codeCommune: '2A999',
                id: 'current-fictional',
                publishedAt: '2026-01-01T00:00:00Z',
              },
            ],
      )
  })
  const depotUrl = await listen(depot)
  const config = {
    mongoUri: `mongodb://status_readonly:fictional-readonly@127.0.0.1:${mongodb.port}/ban_report_status_test`,
    mongoDb: lookup.databaseName,
    depotUrl,
  }
  runtime = createStatusRuntime(config, db)
  let active = runtime
  const unrelated = async () => {
    throw new Error('Subscription storage must not be used by status reads')
  }
  const reportUrl = await listen(
    createReportApp(createEventRepository(db), token, createReportReader(db), {
      statuses: (cogs) => active.read(cogs),
      subscriptions: {
        create: unrelated,
        get: unrelated,
        list: unrelated,
        patch: unrelated,
        remove: unrelated,
      },
    }),
  )
  const app = express()
  app.use(
    '/api/alerts',
    createAlertProxy({ baseUrl: reportUrl, internalToken: token, clientTokens: [] }),
  )
  const publicUrl = await listen(app)
  const read = async (method = 'GET') => {
    const response = await fetch(
      `${publicUrl}/api/alerts/statuts-communes${method === 'GET' ? '?cogs=2A999,2B999,2A999' : ''}`,
      {
        method,
        ...(method === 'POST'
          ? {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                communes: [{ cog: '2A999' }, { cog: '2B999' }, { cog: '2A999' }],
              }),
            }
          : {}),
      },
    )
    return {
      status: response.status,
      body: (await response.json()) as { response: { statuts: Record<string, unknown>[] } },
    }
  }
  assert.equal(
    (await fetch(`${publicUrl}/api/alerts/subscribers`)).status,
    401,
    'Subscriptions still require a named account',
  )
  const before = await read()
  assert.equal(before.status, 200)
  assert.deepEqual(
    before.body.response.statuts.map((row) => row.cog),
    ['2A999', '2B999', '2A999'],
  )
  assert.equal(
    before.body.response.statuts[0].label,
    'Erreur',
    'A success event does not publish Mongo',
  )
  assert.equal(before.body.response.statuts[0].idRevision, 'old-fictional')
  assert.deepEqual(before.body.response.statuts[1], {
    cog: '2B999',
    status: 'warning',
    label: 'Aucune révision',
  })
  const next = published('published-new', 'current-fictional')
  await aliases.insertOne(next.alias)
  await documents.insertOne(next.document)
  assert.equal(
    (await read()).body.response.statuts[0].idRevision,
    'old-fictional',
    'Prepared document is invisible before manifest switch',
  )
  await manifests.replaceOne({ _id: districtId }, next.manifest)
  await documents.deleteOne({ _id: first.document._id })
  const after = await read('POST')
  assert.equal(after.status, 200)
  assert.equal(after.body.response.statuts[0].label, 'Valide')
  assert.equal(after.body.response.statuts[0].idRevision, 'current-fictional')
  assert.equal(after.body.response.statuts[0].tauxCertifies, 50)
  assert.deepEqual((await read()).body.response, after.body.response)
  await documents.updateOne({ _id: next.document._id }, { $unset: { 'payload.voies': '' } })
  const incomplete = await read()
  assert.equal(incomplete.status, 500, 'Lookup cannot read an incomplete publication')
  assert.deepEqual(incomplete.body.response, {})
  await documents.replaceOne({ _id: next.document._id }, next.document)
  const mixed = await fetch(`${publicUrl}/api/alerts/statuts-communes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cogs: ['2A999', { toString: null }, ['2B999']] }),
  })
  assert.equal(mixed.status, 200)
  assert.deepEqual((await mixed.json()).response.statuts, [after.body.response.statuts[0]])
  assert.equal(
    (await fetch(`${reportUrl}/internal/alerts/statuts-communes?cogs=2A999`)).status,
    401,
  )
  assert.equal((await fetch(`${publicUrl}/api/alerts/statuts-communes?cogs=96001`)).status, 400)
  assert.equal(
    (
      await fetch(`${publicUrl}/api/alerts/statuts-communes`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
    ).status,
    400,
  )
  console.info(
    'PASS publication: actual Mongo revision, prepared version hidden, atomic switch, ordered duplicates, GET/POST parity, HTTP errors',
  )
  for (const mode of ['offline', 'malformed', 'mixed', 'empty'] as const) {
    await active.close()
    depotMode = mode
    active = createStatusRuntime(config, db)
    runtime = active
    const result = await read()
    assert.equal(result.status, mode === 'empty' ? 200 : 500)
    if (mode === 'empty') assert.equal(result.body.response.statuts[0].label, 'Aucune révision')
    else assert.ok(!JSON.stringify(result.body).includes('do-not-expose'))
    if (mode === 'mixed') {
      depotMode = 'current'
      assert.equal((await read()).status, 200)
    }
  }
  console.info(
    'PASS unavailability: HTTP failure and unusable revision are errors; explicit empty list alone means absence',
  )
  await active.close()
  active = createStatusRuntime(undefined, db)
  runtime = active
  assert.equal((await read()).status, 500, 'Missing status configuration is unavailable')
  assert.equal(
    (await fetch(`${publicUrl}/api/alerts/communes/2A999/status`)).status,
    200,
    'History remains available without lookup configuration',
  )
  await active.close()
  depotMode = 'current'
  active = createStatusRuntime(config, db)
  runtime = active
  if (process.argv.includes('--review')) {
    console.info(`URL de recette : ${publicUrl}`)
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    await new Promise<void>((done) =>
      terminal.question('Entrée pour arrêter et nettoyer les ressources dédiées.\n', () => done()),
    )
    terminal.close()
  }
} finally {
  for (const server of servers.reverse())
    await new Promise<void>((done) => server.close(() => done()))
  if (runtime) await runtime.close()
  if (mongo) await mongo.close()
  if (database) await database.end()
  for (const id of containers.reverse()) {
    const info = JSON.parse(docker('inspect', id))[0]
    assert.equal(info.Config.Labels['ban.test'], runId, 'Resource identity before cleanup')
    docker('rm', '--force', id)
  }
  console.info('Dedicated status resources removed by verified identity')
}
