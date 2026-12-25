// Parcours transversal : transaction PostgreSQL, frontière HTTP et consommation RabbitMQ réelles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

import express from 'express'
import { Pool } from 'pg'
import rascal from 'rascal'

import { publishConfirmed, reportTopology } from '@ban/rabbitmq/report'

import { createAlertProxy } from '../../ban-core-api/src/routes/alerts/index.js'
import { createReportApp } from '../src/app.js'
import { createEventConsumer, listenForEvents } from '../src/consumer.js'
import { EventConflict } from '../src/event.js'
import { createReportRabbitConfig } from '../src/rabbitmq.config.js'
import { createReportReader } from '../src/reads.js'
import { createEventRepository } from '../src/repository.js'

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
  const writer = createEventRepository(db)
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

  const reportUrl = await listen(createReportApp(writer, token, createReportReader(db)))
  const publicApp = express()
  publicApp.use(
    '/api/alerts',
    createAlertProxy({ baseUrl: reportUrl, internalToken: token, clientTokens: [clientToken] }),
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

  const review = process.argv.includes('--review')
  if (review) {
    console.info(`URL de recette : ${publicUrl}`)
    console.info(`Jeton client fictif : ${clientToken}`)
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    await new Promise<void>((done) =>
      terminal.question('Entrée pour arrêter et nettoyer les ressources dédiées.\n', () => done()),
    )
    terminal.close()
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
      failed: (reason) => publishConfirmed(active, 'reportFailed', { reason }),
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
