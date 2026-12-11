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

import { reportTopology } from '@ban/rabbitmq/report'

import { createAlertProxy } from '../../ban-core-api/src/routes/alerts/index.js'
import { createReportApp } from '../src/app.js'
import { createEventConsumer } from '../src/consumer.js'
import { createDeliveryStore, enqueueDeliveries, runDeliveryBatch } from '../src/deliveries.js'
import { createDestinationPolicy } from '../src/destinations.js'
import { EventConflict } from '../src/event.js'
import { publishConfirmed } from '../src/publication.js'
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
    const active = app.listen(0, '127.0.0.1', () => resolve(active))
    active.once('error', reject)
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
  const writer = createEventRepository(db, { enqueue: enqueueDeliveries })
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
    1,
  )
  assert.equal(
    (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
    0,
  )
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
        'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=+S 2:2 +SDcpu 1 +SDio 1',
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
        options: { mandatory: true, persistent: true },
      },
    }
    broker = await rascal.BrokerAsPromised.create(config)
    const active = broker
    active.on('error', () => {})
    const consumer = createEventConsumer(writer, {
      retry: (value, attempt) =>
        publishConfirmed(active, 'reportRetry', value, { headers: { 'report-attempts': attempt } }),
      failed: (reason) => publishConfirmed(active, 'reportFailed', { reason }),
    })
    const subscription = await active.subscribe('reportCollect')
    subscription.on('error', () => {})
    subscription.on('message', (message, content, ack) => {
      void consumer(content, message.properties.headers?.['report-attempts'], (error) =>
        error ? ack(error, { strategy: 'nack', requeue: true }) : ack(),
      )
    })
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
    const barrier = new Promise<void>((resolve) => {
      subscription.on('message', (_message, content) => {
        if (content.eventId === 'barrier-fictional') resolve()
      })
    })
    await publishConfirmed(active, 'testEvent', { ...event, eventId: 'barrier-fictional' })
    await barrier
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
