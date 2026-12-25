// Parcours transversal : transaction PostgreSQL, frontière HTTP et consommation RabbitMQ réelles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

import express from 'express'
import { Pool } from 'pg'
import rascal from 'rascal'

import { publishConfirmed, reportTopology } from '@ban/rabbitmq/report'

import { createSessionReader } from '../../ban-core-api/src/routes/alerts/accounts.js'
import { createAlertProxy } from '../../ban-core-api/src/routes/alerts/index.js'
import { createReportApp } from '../src/app.js'
import { createEventConsumer, listenForEvents } from '../src/consumer.js'
import { createDeliveryStore, enqueueDeliveries, runDeliveryBatch } from '../src/deliveries.js'
import { createDestinationPolicy } from '../src/destinations.js'
import { EventConflict } from '../src/event.js'
import { createReportRabbitConfig } from '../src/rabbitmq.config.js'
import { createReportReader } from '../src/reads.js'
import { createEventRepository } from '../src/repository.js'
import { createSubscriptionStore } from '../src/subscriptions.js'
import { createWebhookSender } from '../src/webhook.js'

if (process.env.RUN_BAN_REPORT_INTEGRATION_TESTS !== '1')
  throw new Error('Explicit integration activation required')
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  }).trim()
if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith('unix://'))
  throw new Error('Remote Docker forbidden')
const context = JSON.parse(docker('context', 'inspect')) as {
  Endpoints: { docker: { Host: string } }
}[]
assert.ok(context[0].Endpoints.docker.Host.startsWith('unix://'), 'Local Docker required')
const runId = `report-test-${randomUUID()}`
const containers: string[] = []
const token = 'fictional-internal-token-000000000000'
const clientToken = 'fictional-public-token-00000000000000'.padEnd(36, '0').slice(0, 36)
const password = 'fictional-test-only-password'
let database: Pool | undefined
let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
const servers: ReturnType<ReturnType<typeof express>['listen']>[] = []
let reviewTimer: ReturnType<typeof setInterval> | undefined

async function until(check: () => Promise<boolean>, maximum = 45_000) {
  const deadline = Date.now() + maximum
  while (Date.now() < deadline) {
    try {
      if (await check()) return
    } catch {
      /* Démarrage en cours. */
    }
    await delay(100)
  }
  throw new Error('Dedicated resource readiness deadline exceeded')
}
function container(name: string, image: string, args: string[], port: string, target: string) {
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
    target,
    '--publish',
    `127.0.0.1::${port}`,
    ...args,
    image,
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  containers.push(id)
  const info = JSON.parse(docker('inspect', id))[0]
  assert.equal(info.Config.Labels['ban.test'], runId)
  assert.ok(
    info.Mounts.every((mount: { Type: string }) => mount.Type === 'tmpfs'),
    'No persistent volumes',
  )
  const binding = info.NetworkSettings.Ports[`${port}/tcp`][0]
  assert.equal(binding.HostIp, '127.0.0.1')
  return { id, port: Number(binding.HostPort) }
}
async function listen(app: ReturnType<typeof express>) {
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const active = app.listen(0, '127.0.0.1', (error) => (error ? reject(error) : resolve(active)))
  })
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

try {
  const pg = container(
    'postgres',
    'postgres:17-alpine',
    [
      '--env',
      'POSTGRES_DB=ban_report_test',
      '--env',
      'POSTGRES_USER=report_test',
      '--env',
      `POSTGRES_PASSWORD=${password}`,
    ],
    '5432',
    '/var/lib/postgresql/data',
  )
  database = new Pool({
    host: '127.0.0.1',
    port: pg.port,
    user: 'report_test',
    password,
    database: 'ban_report_test',
    connectionTimeoutMillis: 1000,
  })
  const db = database
  await until(async () => {
    await db.query('SELECT 1')
    return true
  })
  assert.equal(
    (await db.query('SELECT current_database() AS name')).rows[0].name,
    'ban_report_test',
  )
  await db.query(`CREATE SCHEMA ban;
    CREATE TYPE ban.enum_revisions_status AS ENUM ('success','error','warning','info');
    CREATE TABLE ban.revisions (id uuid PRIMARY KEY, "revisionId" varchar(255) NOT NULL,
      cog varchar(5) NOT NULL, "districtId" uuid, "districtName" varchar(100),
      status ban.enum_revisions_status NOT NULL, message text, "createdAt" timestamptz NOT NULL)`)
  await db.query(
    await readFile(
      new URL(
        '../../../packages/prisma-client/prisma/migrations/0017_ban_report_events/migration.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  await db.query(`CREATE TABLE ban.subscribers (id uuid PRIMARY KEY,"subscriptionName" varchar(255),
    "webhookUrl" varchar(500) UNIQUE NOT NULL,"districtsToFollow" varchar(255)[] DEFAULT '{}',
    "statusesToFollow" varchar(255)[] DEFAULT '{error,warning}',"isActive" boolean NOT NULL DEFAULT true,
    "createdBy" varchar(255),"createdByEmail" varchar(255),"createdAt" timestamptz NOT NULL)`)
  await db.query(
    await readFile(
      new URL(
        '../../../packages/prisma-client/prisma/migrations/0019_ban_report_delivery/migration.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  // Même INSERT que le collecteur sans prise en charge des webhooks.
  const legacyInsert = (eventId: string) =>
    db.query(
      `INSERT INTO ban_report.event (producer,event_id,id,fingerprint,payload)
     VALUES ('legacy',$1,gen_random_uuid(),repeat('0',64),jsonb_build_object(
       'schemaVersion',1,'producer','legacy','eventId',$1::text))
     ON CONFLICT (producer,event_id) DO NOTHING RETURNING id`,
      [eventId],
    )
  const historical = await legacyInsert('historical')
  await db.query(
    await readFile(
      new URL(
        '../../../packages/prisma-client/prisma/migrations/0024_report_collector_version/migration.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  assert.deepEqual((await db.query('SELECT id,collector_version FROM ban_report.event')).rows, [
    { id: historical.rows[0].id, collector_version: 1 },
  ])
  await assert.rejects(legacyInsert('rollback'), { code: '23502', column: 'collector_version' })
  const writer = createEventRepository(db)
  const received: { body: unknown; headers: Record<string, unknown> }[] = []
  let failSink = false,
    redirectSink = false,
    redirected = 0
  const sink = express()
  sink.use(express.json({ limit: '128kb' }))
  sink.post('/hook', (request, response) => {
    received.push({ body: request.body, headers: request.headers })
    if (redirectSink) response.redirect(307, '/redirected')
    else response.status(failSink ? 503 : 204).end()
  })
  sink.post('/redirected', (_request, response) => {
    redirected++
    response.status(204).end()
  })
  const sinkUrl = await listen(sink)
  const policy = createDestinationPolicy([{ origin: sinkUrl, addresses: ['127.0.0.1'] }])
  const subscriptions = createSubscriptionStore(db, policy)
  const deliveryStore = createDeliveryStore(db),
    sender = createWebhookSender(policy)
  const userToken = 'u'.repeat(36),
    otherToken = 'o'.repeat(36),
    adminToken = 'a'.repeat(36)
  const accounts = [
    ['owner', userToken, 'user'],
    ['other', otherToken, 'user'],
    ['admin', adminToken, 'admin'],
  ].map(([id, token, role]) => ({
    id,
    role: role as 'user' | 'admin',
    tokenSha256: createHash('sha256').update(token).digest('hex'),
  }))
  const event = {
    schemaVersion: 1 as const,
    eventId: 'fictional-event',
    producer: 'test',
    type: 'operation.changed',
    occurredAt: '2026-01-01T00:00:00Z',
    severity: 'info' as const,
  }
  const [first, replay] = await Promise.all([writer.append(event), writer.append(event)])
  assert.equal(first.id, replay.id)
  assert.equal(
    (await db.query('SELECT count(*)::int AS count FROM ban_report.event')).rows[0].count,
    2,
  )
  assert.equal(
    (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
    0,
  )
  assert.deepEqual(
    (
      await db.query(
        'SELECT id, collector_version FROM ban_report.event WHERE collector_version<>1',
      )
    ).rows,
    [{ id: first.id, collector_version: 2 }],
  )
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ban_report.delivery')).rows[0].n, 0)
  await assert.rejects(writer.append({ ...event, severity: 'error' }), EventConflict)
  console.info(
    'PASS PostgreSQL: atomic replay, conflict and operational event without fake revision',
  )

  const reportUrl = await listen(
    createReportApp(writer, token, createReportReader(db), { subscriptions }),
  )
  const publicApp = express()
  publicApp.use(
    '/api/alerts',
    createAlertProxy({
      baseUrl: reportUrl,
      internalToken: token,
      clientTokens: [clientToken],
      readSession: createSessionReader(db),
      accounts,
    }),
  )
  publicApp.use(express.json({ limit: '20mb' }))
  const publicUrl = await listen(publicApp)
  const body = JSON.stringify({ revisionId: 'revision-fictional', cog: '2A999', status: 'warning' })
  const headers = {
    authorization: `Token ${clientToken}`,
    'content-type': 'application/json',
    'idempotency-key': 'stable-http-key',
  }
  const response = await fetch(`${publicUrl}/api/alerts/revisions`, {
    method: 'POST',
    headers,
    body,
  })
  assert.equal(response.status, 201)
  const stored = (await response.json()) as { response: { id: string } }
  const repeated = await fetch(`${publicUrl}/api/alerts/revisions`, {
    method: 'POST',
    headers,
    body,
  })
  assert.equal(repeated.status, 201)
  assert.equal(((await repeated.json()) as typeof stored).response.id, stored.response.id)
  const denied = await fetch(`${publicUrl}/api/alerts/revisions`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(denied.status, 401)
  const direct = await fetch(`${reportUrl}/internal/events`, {
    method: 'POST',
    body: JSON.stringify(event),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(direct.status, 401)
  const oversized = await fetch(`${publicUrl}/api/alerts/revisions`, {
    method: 'POST',
    headers,
    body: Readable.from(['{"padding":"', 'x'.repeat(140_000), '"}']),
    duplex: 'half',
  } as RequestInit & { duplex: string })
  assert.equal(oversized.status, 413)
  assert.equal(
    (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
    1,
  )
  const statusResponse = await fetch(`${publicUrl}/api/alerts/communes/2A999/status`)
  assert.equal(statusResponse.status, 200)
  const summary = (await statusResponse.json()) as {
    response: { revisions_recentes: { id: string }[] }
  }
  assert.equal(summary.response.revisions_recentes[0].id, stored.response.id)
  assert.equal((await fetch(`${publicUrl}/api/alerts/communes/2B999/status`)).status, 404)
  assert.equal((await fetch(`${publicUrl}/api/alerts/errors-summary?limit=-1`)).status, 400)
  assert.equal((await fetch(`${publicUrl}/api/alerts/errors-summary?limit=501`)).status, 400)
  const warningResponse = await fetch(`${publicUrl}/api/alerts/warnings-summary`)
  assert.equal(warningResponse.status, 200)
  const warning = (await warningResponse.json()) as { response: { total: number } }
  assert.equal(warning.response.total, 1)
  console.info(
    'PASS HTTP: public facade, separate internal token, refusal and stable receipt on replay',
  )

  const subscriptionCall = async (
    method: string,
    path: string,
    body?: unknown,
    accountToken = userToken,
  ) =>
    fetch(`${publicUrl}/api/alerts${path}`, {
      method,
      headers: {
        authorization: `Token ${accountToken}`,
        'content-type': 'application/json',
        'x-ban-account-id': 'forged',
        'x-ban-account-role': 'admin',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  // Une session préexistante non vérifiée ne doit pas obtenir de jeton à la migration.
  await db.query(`CREATE TABLE ban.session (sub text NOT NULL, email text NOT NULL);
    INSERT INTO ban.session VALUES ('unverified', 'unverified@example.test')`)
  const migration = await readFile(
    new URL(
      '../../../packages/prisma-client/prisma/migrations/0023_verified_session_lookup/migration.sql',
      import.meta.url,
    ),
    'utf8',
  )
  await db.query(migration)
  assert.equal((await db.query('SELECT "tokenHash" FROM ban.session')).rows[0].tokenHash, null)
  for (const [sub, expiry, idle] of [
    ['agent', 1, 1],
    ['colleague', 1, 1],
    ['expired', -1, 1],
    ['idle', 1, 3],
  ] as const) {
    await db.query(
      `INSERT INTO ban.session (sub,email,"tokenHash","expiresAt","lastSeenAt")
      VALUES ($1,$2,$3,now()+make_interval(hours=>$4),now()-make_interval(hours=>$5))`,
      [sub, `${sub}@example.test`, createHash('sha256').update(sub).digest('hex'), expiry, idle],
    )
  }
  await db.query(migration)
  const sessionCall = (session: string, method = 'GET', path = '/subscribers', body?: unknown) =>
    fetch(`${publicUrl}/api/alerts${path}`, {
      method,
      headers: {
        authorization: `Token ${clientToken}`,
        'content-type': 'application/json',
        'x-ban-session-owner': Buffer.from(JSON.stringify({ id: 'agent' })).toString('base64url'),
        'x-ban-account-role': 'admin',
        ...(session ? { 'x-ban-session': session } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  for (const session of ['', 'unverified', 'expired', 'idle', 'unknown'])
    assert.equal((await sessionCall(session)).status, 401)
  const wrongToken = await fetch(`${publicUrl}/api/alerts/subscribers`, {
    headers: { authorization: 'Token wrong', 'x-ban-session': 'agent' },
  })
  assert.equal(wrongToken.status, 401)
  assert.deepEqual(await wrongToken.json(), { error: 'Invalid token' })
  const invalidId = await sessionCall('agent', 'GET', '/subscription/invalid')
  assert.equal(invalidId.status, 400)
  assert.equal(
    ((await invalidId.json()) as { message: string }).message,
    "Identifiant d'abonnement invalide",
  )
  const subject = 'équipe/+'.padEnd(255, 'x')
  await db.query(`UPDATE ban.session SET sub=$1 WHERE sub='agent'`, [subject])
  const scoped = await sessionCall('agent', 'POST', '/subscribers', {
    webhookUrl: `${sinkUrl}/scoped`,
  })
  assert.equal(scoped.status, 201)
  const scopedId = ((await scoped.json()) as { response: { id: string } }).response.id
  const filter = `/subscribers?createdBy=${encodeURIComponent(subject)}`
  const filtered = await subscriptionCall('GET', filter, undefined, adminToken)
  assert.equal(filtered.status, 200)
  const filteredList = (await filtered.json()) as { response: { subscriptions: { id: string }[] } }
  assert.deepEqual(
    filteredList.response.subscriptions.map((row) => row.id),
    [scopedId],
  )
  assert.equal((await subscriptionCall('GET', filter)).status, 403)
  assert.equal((await sessionCall('agent', 'DELETE', `/subscription/${scopedId}`)).status, 200)
  await db.query(`UPDATE ban.session SET sub='agent' WHERE sub=$1`, [subject])
  const made = await sessionCall('agent', 'POST', '/subscribers', {
    webhookUrl: `${sinkUrl}/session`,
    createdBy: 'colleague',
    createdByEmail: 'forged@example.test',
  })
  assert.equal(made.status, 201)
  const sessionId = ((await made.json()) as { response: { id: string } }).response.id
  const path = `/subscription/${sessionId}`
  assert.ok(
    (
      await db.query(`SELECT "lastSeenAt" > now()-interval '5 minutes' AS active
    FROM ban.session WHERE sub='agent'`)
    ).rows[0].active,
  )
  const responseList = await sessionCall('agent', 'GET', '/subscribers?createdBy=colleague')
  const listing = (
    (await responseList.json()) as { response: { subscriptions: Record<string, unknown>[] } }
  ).response.subscriptions
  assert.equal(listing.length, 1)
  assert.equal(listing[0].createdBy, 'agent')
  assert.equal(listing[0].createdByEmail, 'agent@example.test')
  for (const method of ['GET', 'PATCH', 'DELETE'])
    assert.equal(
      (
        await sessionCall(
          'colleague',
          method,
          path,
          method === 'PATCH' ? { createdBy: 'agent', isActive: false } : undefined,
        )
      ).status,
      404,
    )
  const empty = await sessionCall('agent', 'PATCH', path, { createdBy: 'agent' })
  assert.equal(empty.status, 400)
  assert.equal(((await empty.json()) as { message: string }).message, 'Aucune donnée à modifier')
  assert.equal((await sessionCall('agent', 'PATCH', path, { isActive: false })).status, 200)
  assert.equal((await sessionCall('agent', 'DELETE', path)).status, 200)
  await db.query('UPDATE ban.session SET "expiresAt"=now() WHERE sub=\'agent\'')
  assert.equal((await sessionCall('agent')).status, 401)
  console.info('PASS session: migration, inactivity, expiration, owner, revocation and isolation')

  const created = await subscriptionCall('POST', '/subscribers', {
    webhookUrl: `${sinkUrl}/hook`,
    districtsToFollow: ['96001'],
    statusesToFollow: ['info'],
  })
  assert.equal(created.status, 201)
  const subscriptionId = ((await created.json()) as { response: { id: string } }).response.id
  assert.equal((await subscriptionCall('GET', '/subscribers')).status, 200)
  assert.equal((await subscriptionCall('GET', `/subscription/${subscriptionId}`)).status, 200)
  assert.equal(
    (await subscriptionCall('GET', `/subscription/${subscriptionId}`, undefined, otherToken))
      .status,
    404,
  )
  assert.equal(
    (await subscriptionCall('GET', `/subscription/${subscriptionId}`, undefined, adminToken))
      .status,
    200,
  )
  for (const body of [{ createdBy: 'another' }, { webhookUrl: 'https://changed.example.test' }]) {
    assert.equal(
      (await subscriptionCall('PATCH', `/subscription/${subscriptionId}`, body, adminToken)).status,
      400,
    )
  }
  assert.equal(
    (
      await subscriptionCall('POST', '/subscribers', {
        webhookUrl: `${sinkUrl}/hook`,
        createdBy: 'another',
      })
    ).status,
    403,
  )
  const notification = { ...event, eventId: 'delivery-fixture', cog: '96001' }
  const journal = await writer.append(notification)
  await writer.append(notification)
  assert.equal(
    (
      await db.query('SELECT count(*)::int AS n FROM ban_report.delivery WHERE event_id=$1', [
        journal.id,
      ])
    ).rows[0].n,
    1,
  )
  const [claimedA, claimedB] = await Promise.all([deliveryStore.claim(), deliveryStore.claim()])
  const claims = [claimedA, claimedB].filter((value) => value !== undefined)
  assert.equal(claims.length, 1)
  const claimed = claims[0]
  assert.ok(claimed)
  await deliveryStore.finish(claimed, await sender(claimed))
  assert.equal(received.length, 1)
  assert.equal(received[0].headers.authorization, undefined)
  assert.equal(received[0].headers['x-ban-account-id'], undefined)
  assert.equal(
    (await db.query('SELECT state FROM ban_report.delivery WHERE event_id=$1', [journal.id]))
      .rows[0].state,
    'delivered',
  )
  await writer.append({ ...notification, eventId: 'delivery-retry-fixture' })
  failSink = true
  for (let attempt = 1; attempt <= 5; attempt++) {
    await db.query(
      "UPDATE ban_report.delivery SET available_at=clock_timestamp() WHERE state='pending'",
    )
    assert.equal(await runDeliveryBatch(deliveryStore, sender), 1)
  }
  const terminal = (
    await db.query(
      "SELECT state,attempts,last_reason FROM ban_report.delivery WHERE state='failed'",
    )
  ).rows[0]
  assert.deepEqual(terminal, { state: 'failed', attempts: 5, last_reason: 'http_failure' })
  failSink = false
  redirectSink = true
  await writer.append({ ...notification, eventId: 'delivery-redirect-fixture' })
  await runDeliveryBatch(deliveryStore, sender)
  assert.equal(redirected, 0)
  assert.equal(
    (await subscriptionCall('PATCH', `/subscription/${subscriptionId}`, { isActive: false }))
      .status,
    200,
  )
  await runDeliveryBatch(deliveryStore, sender)
  assert.equal(
    (await db.query("SELECT count(*)::int AS n FROM ban_report.delivery WHERE state='cancelled'"))
      .rows[0].n,
    1,
  )
  const toggle = async (isActive: boolean) => {
    assert.equal(
      (await subscriptionCall('PATCH', `/subscription/${subscriptionId}`, { isActive })).status,
      200,
    )
  }
  await toggle(true)
  await writer.append({ ...notification, eventId: 'already-claimed' })
  const inFlight = await deliveryStore.claim()
  assert.ok(inFlight)
  await writer.append({ ...notification, eventId: 'still-pending' })
  await toggle(false)
  await toggle(true)
  await deliveryStore.finish(inFlight, { ok: false, reason: 'transport_failure' })
  await db.query("UPDATE ban_report.delivery SET available_at=now() WHERE state='pending'")
  assert.equal(await deliveryStore.claim(), undefined)
  assert.equal(
    (await db.query("SELECT count(*)::int AS n FROM ban_report.delivery WHERE state='cancelled'"))
      .rows[0].n,
    3,
  )
  await writer.append({ ...notification, eventId: 'new-after-enable' })
  const after = await deliveryStore.claim()
  assert.equal(after?.event.eventId, 'new-after-enable')
  assert.ok(after)
  await toggle(false)
  await deliveryStore.finish(after, { ok: true, status: 204 })
  assert.equal(
    (await db.query('SELECT state FROM ban_report.delivery WHERE id=$1', [after.id])).rows[0].state,
    'delivered',
  )
  console.info('PASS reactivation: no old pending delivery or retry, already sent success retained')
  // L’enregistrement prend le verrou en premier. La désactivation doit voir sa livraison.
  await toggle(true)
  const pending = await db.connect()
  try {
    await pending.query('BEGIN')
    const eventId = (
      await pending.query("SELECT id FROM ban_report.event WHERE event_id='fictional-event'")
    ).rows[0].id
    await enqueueDeliveries(pending, notification, eventId)
    const disabling = toggle(false)
    await until(
      async () =>
        (
          await db.query(
            "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'UPDATE ban.subscribers%'",
          )
        ).rowCount === 1,
    )
    await pending.query('COMMIT')
    await disabling
    assert.equal(
      (await db.query('SELECT state FROM ban_report.delivery WHERE event_id=$1', [eventId])).rows[0]
        .state,
      'cancelled',
    )
  } finally {
    await pending.query('ROLLBACK')
    pending.release()
  }
  const rollbackWriter = createEventRepository(db, {
    enqueue: async () => {
      throw new Error('synthetic enqueue failure')
    },
  })
  await assert.rejects(
    rollbackWriter.append({ ...notification, eventId: 'rollback-delivery-fixture' }),
  )
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM ban_report.event WHERE event_id='rollback-delivery-fixture'",
      )
    ).rows[0].n,
    0,
  )
  assert.equal((await subscriptionCall('DELETE', `/subscription/${subscriptionId}`)).status, 200)
  assert.equal((await subscriptionCall('GET', `/subscription/${subscriptionId}`)).status, 404)
  console.info(
    'PASS subscriptions/delivery: five routes, owner/admin, atomic jobs, concurrent claim, retry limit, no redirect, cancellation, rollback',
  )

  const review = process.argv.includes('--review')
  if (review) {
    reviewTimer = setInterval(() => {
      void runDeliveryBatch(deliveryStore, sender).catch(() =>
        console.error('Delivery fixture failed'),
      )
    }, 1000)
    redirectSink = false
    console.info(`URL de recette : ${publicUrl}`)
    console.info(`URL webhook fictif : ${sinkUrl}/hook`)
    console.info(`Jeton abonnement fictif : ${userToken}`)
    console.info('Les requêtes reçues par le webhook sont comptées et affichées sans contenu.')
    let lastReceived = received.length
    sink.use((_request, _response, next) => next())
    const observed = setInterval(() => {
      if (received.length !== lastReceived) {
        console.info(`Webhooks reçus : ${received.length}`)
        lastReceived = received.length
      }
    }, 1000)

    console.info(`Jeton client fictif : ${clientToken}`)
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    await new Promise<void>((done) =>
      terminal.question('Entrée pour arrêter et nettoyer les ressources dédiées.\n', () => done()),
    )
    terminal.close()
    clearInterval(observed)
  }

  if (!review) {
    await db.query(`INSERT INTO ban.revisions (id, "revisionId", cog, status, "createdAt") VALUES
      (gen_random_uuid(),'revision-fictional','2A999','success',now()+interval '1 day'),
      (gen_random_uuid(),'revision-fictional','2B999','success',now()),
      (gen_random_uuid(),'next','2A999','success',now()+interval '2 days')`)
    const reader = createReportReader(db)
    assert.deepEqual(await reader.warnings(10), [])
    await db.query(`INSERT INTO ban.revisions (id, "revisionId", cog, status, "createdAt")
       VALUES (gen_random_uuid(),'revision-fictional','2B999','warning',now()-interval '1 day')`)
    assert.deepEqual(
      (await reader.warnings(10)).map((row) => row.cog),
      ['2B999'],
    )
    console.info('PASS PostgreSQL: warning isolated by commune across shared revisions')
    await db.query(`INSERT INTO ban.revisions (id, "revisionId", cog, status, "createdAt") VALUES
      ('00000000-0000-4000-8000-000000000011','tied-a','01001','warning',now()),
      ('00000000-0000-4000-8000-000000000012','tied-b','01001','error',now())`)
    assert.equal((await reader.errors(10)).find((row) => row.cog === '01001')?.revisionId, 'tied-b')
    assert.ok(!(await reader.warnings(10)).some((row) => row.cog === '01001'))
    const recent = (await reader.commune('01001', 1))?.revisions_recentes
    assert.ok(Array.isArray(recent) && recent[0].revisionId === 'tied-b')
    const rabbit = container(
      'rabbit',
      'rabbitmq:3.13-management',
      [
        '--env',
        'RABBITMQ_DEFAULT_USER=report_test',
        '--env',
        `RABBITMQ_DEFAULT_PASS=${password}`,
        '--env',
        'RABBITMQ_DEFAULT_VHOST=report_test',
        '--env',
        // Accélérer seulement la nouvelle tentative du courtier de test après perte de routage.
        'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=+S 2:2 +SDcpu 1 +SDio 1 -rabbit dead_letter_worker_publisher_confirm_timeout 1000',
        '--env',
        'RABBITMQ_CTL_ERL_ARGS=+S 1:1 +SDcpu 1 +SDio 1',
      ],
      '5672',
      '/var/lib/rabbitmq',
    )
    await until(async () => {
      docker('exec', '--user', 'rabbitmq', rabbit.id, 'rabbitmq-diagnostics', '-q', 'check_running')
      return true
    })
    const names = reportTopology(runId)
    const config = createReportRabbitConfig(
      { protocol: 'amqp', hostname: '127.0.0.1', port: rabbit.port, user: 'report_test', password },
      'report_test',
      runId,
      50,
    )
    const vhost = config.vhosts?.report_test
    assert.ok(vhost)
    vhost.publications = {
      ...vhost.publications,
      testEvent: {
        exchange: names.exchange,
        routingKey: names.routingKey,
        confirm: true,
        options: { mandatory: true, persistent: true, contentType: 'application/json' },
      },
    }
    // Laisser expirer le message sans liaison, puis rétablir la topologie complète.
    const disconnected = structuredClone(config)
    assert.ok(disconnected.vhosts)
    disconnected.vhosts.report_test.bindings = []
    broker = await rascal.BrokerAsPromised.create(disconnected)
    broker.on('error', () => {})
    await publishConfirmed(
      broker,
      'reportRetry',
      { ...event, eventId: 'unrouted-retry' },
      { 'report-attempts': 1 },
    )
    await until(async () =>
      docker('logs', rabbit.id)
        .split('\n')
        .some(
          (line) =>
            line.includes(names.retry) && line.includes('Cannot forward any dead-letter messages'),
        ),
    )
    await broker.shutdown()
    vhost.subscriptions = { ...vhost.subscriptions, inspectFailures: { queue: names.failed } }
    broker = await rascal.BrokerAsPromised.create(config)
    const active = broker
    active.on('error', () => {})
    const consumer = createEventConsumer(writer, {
      retry: (value, attempt) =>
        publishConfirmed(active, 'reportRetry', value, { 'report-attempts': attempt }),
      failed: (reason, event) => publishConfirmed(active, 'reportFailed', { reason, event }),
    })
    const subscription = await active.subscribe('reportCollect')
    let subscriptionError: Error | undefined
    subscription.on('error', () => {
      subscriptionError = new Error('Collector subscription failed')
    })
    listenForEvents(subscription, consumer)
    await until(
      async () =>
        (
          await db.query(
            "SELECT count(*)::int AS n FROM ban_report.event WHERE event_id='unrouted-retry'",
          )
        ).rows[0].n === 1,
    )
    const failures = await active.subscribe('inspectFailures')
    failures.on('error', () => {})
    const rejected: unknown[] = []
    failures.on('message', (_message, content, ack) => {
      rejected.push(content)
      ack()
    })
    await publishConfirmed(active, 'testEvent', Buffer.from('{'))
    await until(async () => rejected.length > 0)
    assert.deepEqual(rejected, [{ reason: 'invalid-event' }])
    console.info(
      'PASS RabbitMQ: retained expired retry without route and quarantined malformed JSON',
    )
    // Indisponibilité isolée des livraisons. Aucun succès sans journal et projection atomiques.
    const unavailable = { ...notification, revisionId: 'storage-amqp', eventId: 'storage-amqp' }
    const submit = () =>
      fetch(`${publicUrl}/api/alerts/revisions`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'storage-http' },
        body: JSON.stringify({ revisionId: 'storage-http', cog: '96001', status: 'info' }),
      })
    assert.equal(
      (
        await subscriptionCall('POST', '/subscribers', {
          webhookUrl: `${sinkUrl}/replay`,
          statusesToFollow: ['info'],
          districtsToFollow: ['96001'],
        })
      ).status,
      201,
    )
    const counts = async () =>
      (
        await db.query(`SELECT
       (SELECT count(*)::int FROM ban_report.event WHERE event_id IN ('storage-http','storage-amqp')) AS events,
       (SELECT count(*)::int FROM ban.revisions WHERE "revisionId" IN ('storage-http','storage-amqp')) AS revisions,
       (SELECT count(*)::int FROM ban_report.delivery d JOIN ban_report.event e ON e.id=d.event_id
        WHERE e.event_id IN ('storage-http','storage-amqp')) AS jobs`)
      ).rows[0]
    await db.query('ALTER TABLE ban_report.delivery RENAME TO unavailable_delivery')
    try {
      assert.equal((await submit()).status, 500)
      await publishConfirmed(active, 'testEvent', unavailable)
      await until(async () => rejected.length === 2)
      assert.deepEqual(rejected[1], { reason: 'storage-retry-exhausted', event: unavailable })
    } finally {
      await db.query('ALTER TABLE ban_report.unavailable_delivery RENAME TO delivery')
    }
    assert.deepEqual(await counts(), { events: 0, revisions: 0, jobs: 0 })
    for (let i = 0; i < 2; i++) {
      assert.equal((await submit()).status, 201)
      await publishConfirmed(active, 'testEvent', unavailable)
    }
    await until(async () => (await counts()).jobs === 2)
    assert.deepEqual(await counts(), { events: 2, revisions: 2, jobs: 2 })
    console.info(
      'PASS delivery outage: HTTP refusal, RabbitMQ quarantine, atomic idempotent replay',
    )
    await publishConfirmed(active, 'testEvent', { ...event, eventId: 'rabbit-fictional' })
    await until(
      async () =>
        (
          await db.query(
            "SELECT count(*)::int AS count FROM ban_report.event WHERE event_id='rabbit-fictional'",
          )
        ).rows[0].count === 1,
    )
    await publishConfirmed(active, 'testEvent', { ...event, eventId: 'rabbit-fictional' })
    let delivered = false
    subscription.on('message', (_message, content) => {
      if (content?.eventId === 'barrier-fictional') delivered = true
    })
    await publishConfirmed(active, 'testEvent', { ...event, eventId: 'barrier-fictional' })
    await until(async () => delivered || subscriptionError !== undefined)
    if (subscriptionError) throw subscriptionError
    assert.deepEqual(await counts(), { events: 2, revisions: 2, jobs: 2 })
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS count FROM ban_report.event WHERE event_id='rabbit-fictional'",
        )
      ).rows[0].count,
      1,
    )
    console.info(
      'PASS RabbitMQ: confirmed routing, actual consumer, durable replay without duplicate',
    )
  }
} finally {
  clearInterval(reviewTimer)
  for (const server of servers) await new Promise<void>((done) => server.close(() => done()))
  if (broker) await broker.shutdown()
  if (database) await database.end()
  for (const id of containers.reverse()) {
    const info = JSON.parse(docker('inspect', id))[0]
    assert.equal(info.Config.Labels['ban.test'], runId, 'Resource identity before cleanup')
    docker('rm', '--force', id)
  }
  console.info('Dedicated resources removed by verified container identity')
}
