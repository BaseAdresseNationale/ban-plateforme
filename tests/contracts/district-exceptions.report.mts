/** Recette transversale explicite : processus réels dans des worktrees compagnons, sans stack fusionnée. */
import assert from 'node:assert/strict'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { type Server, createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { Pool } from 'pg'

import { districtExceptionsRouterFromEnvironment } from '../../apps/ban-core-api/src/routes/district-exceptions/index.js'

const enabled = process.env.RUN_DISTRICT_EXCEPTION_REPORT_TESTS === '1'
const root = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(new URL('../../package.json', import.meta.url))
const express = createRequire(new URL('../../apps/ban-core-api/package.json', import.meta.url))(
  'express',
)
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

async function until(check: () => Promise<boolean>, description: string, maximum = 45000) {
  const deadline = Date.now() + maximum
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(100)
  }
  throw new Error(`Dedicated resource deadline: ${description}`)
}

interface ProcessHandle {
  process: ChildProcess
  output(): string
  stop(): Promise<void>
}

function startProcess(directory: string, entry: string, environment: Record<string, string>) {
  let output = ''
  const process = spawn(globalThis.process.execPath, ['--import', require.resolve('tsx'), entry], {
    cwd: directory,
    env: { PATH: globalThis.process.env.PATH, TZ: 'UTC', ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString('utf8')).slice(-16000)
  }
  process.stdout?.on('data', collect)
  process.stderr?.on('data', collect)
  let failed = false
  process.on('error', () => {
    failed = true
  })
  const handle: ProcessHandle = {
    process,
    output: () => output,
    async stop() {
      if (process.exitCode !== null || process.signalCode !== null || failed) return
      process.kill('SIGTERM')
      const deadline = Date.now() + 15000
      while (process.exitCode === null && process.signalCode === null && Date.now() < deadline)
        await delay(50)
      if (process.exitCode === null && process.signalCode === null) {
        process.kill('SIGKILL')
        await new Promise<void>((done) => process.once('exit', () => done()))
      }
    },
  }
  return handle
}

async function ready(handle: ProcessHandle, text: string) {
  await until(async () => {
    if (handle.process.exitCode !== null || handle.process.signalCode !== null)
      throw new Error('Dedicated application process exited before readiness')
    return handle.output().includes(text)
  }, 'application readiness')
}

async function reportCompanion(directory: string) {
  const companion = await realpath(directory)
  assert.notEqual(companion, await realpath(root), 'Separate companion checkout required')
  const manifest = JSON.parse(
    await readFile(resolve(companion, 'apps/ban-report/package.json'), 'utf8'),
  )
  assert.equal(manifest.name, '@ban/ban-report')
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: companion,
    encoding: 'utf8',
  }).trim()
  assert.match(sha, /^[a-f0-9]{40}$/)
  assert.equal(
    execFileSync('git', ['status', '--porcelain'], {
      cwd: companion,
      encoding: 'utf8',
    }).trim(),
    '',
    'Companion sources must be committed before qualification',
  )
  return { directory: companion, sha }
}

test('real district exception relay and report collector across worktrees', {
  skip: !enabled,
}, async (t) => {
  assert.equal(Number(process.versions.node.split('.')[0]), 24, 'Manifest Node engine required')
  assert.ok(process.env.BAN_REPORT_COMPANION_DIR, 'Explicit report companion directory required')
  const report = await reportCompanion(process.env.BAN_REPORT_COMPANION_DIR)
  const companion = report.directory
  const webhookCompanion = process.env.BAN_REPORT_WEBHOOK_COMPANION_DIR
    ? await reportCompanion(process.env.BAN_REPORT_WEBHOOK_COMPANION_DIR)
    : undefined
  console.info(`Companion report checkout: ${report.sha}`)
  if (webhookCompanion) console.info(`Companion webhook checkout: ${webhookCompanion.sha}`)

  const suffix = randomBytes(6).toString('hex')
  const prefix = `district-report-${suffix}`
  const database = `district_report_${suffix}`
  const startedAt = Date.now()
  const password = 'synthetic-only'
  const token = 'test-only-internal-token-0000000000000000'
  const reportToken = 'test-only-report-token-000000000000000000'
  const publicToken = '00000000-0000-4000-8000-000000000001'
  const containers: {
    id: string
    name: string
    image: string
    imageId: string
    target: string
    port: string
  }[] = []
  const processes: ProcessHandle[] = []
  let owner: Pool | undefined
  let gateway: Server | undefined
  let receiver: Server | undefined
  let exceptionDirectory: string | undefined
  let exceptionFile: string | undefined

  const inspectOwned = (resource: (typeof containers)[number]) => {
    const [state] = JSON.parse(docker('inspect', resource.id))
    assert.equal(state.Id, resource.id)
    assert.equal(state.Name, `/${resource.name}`)
    assert.equal(state.Config.Labels['ban.district-report.test'], prefix)
    assert.equal(state.Config.Image, resource.image)
    assert.equal(state.Image, resource.imageId)
    assert.ok(Date.parse(state.Created) >= startedAt - 1000)
    assert.ok(state.HostConfig.Tmpfs[resource.target])
    assert.ok(state.Mounts.every((mount: { Type: string }) => mount.Type === 'tmpfs'))
    const [binding] = state.NetworkSettings.Ports[`${resource.port}/tcp`]
    assert.equal(binding.HostIp, '127.0.0.1')
    return Number(binding.HostPort)
  }
  const container = (
    name: string,
    image: string,
    target: string,
    port: string,
    environment: string[],
  ) => {
    const imageId = JSON.parse(docker('image', 'inspect', image))[0].Id as string
    const id = docker(
      'run',
      '--detach',
      '--pull=never',
      '--name',
      `${prefix}-${name}`,
      '--label',
      `ban.district-report.test=${prefix}`,
      '--publish',
      `127.0.0.1::${port}`,
      '--tmpfs',
      `${target}:rw`,
      ...environment.flatMap((value) => ['--env', value]),
      image,
    )
    assert.match(id, /^[a-f0-9]{64}$/)
    const resource = { id, name: `${prefix}-${name}`, image, imageId, target, port }
    containers.push(resource)
    return { ...resource, boundPort: inspectOwned(resource) }
  }
  const verifyOwner = async () => {
    for (const resource of containers) inspectOwned(resource)
    assert.ok(owner)
    assert.deepEqual(
      (await owner.query('SELECT current_database() AS database, current_user AS role')).rows[0],
      { database, role: 'cross_owner' },
    )
  }
  try {
    const endpoint = JSON.parse(
      docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'),
    )
    assert.match(endpoint, /^unix:\/\//)
    if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:\/\//)
    const pg = container('postgres', 'postgres:17-alpine', '/var/lib/postgresql/data', '5432', [
      'POSTGRES_USER=cross_owner',
      `POSTGRES_PASSWORD=${password}`,
      `POSTGRES_DB=${database}`,
    ])
    owner = new Pool({
      host: '127.0.0.1',
      port: pg.boundPort,
      database,
      user: 'cross_owner',
      password,
      connectionTimeoutMillis: 1000,
      statement_timeout: 10000,
      max: 4,
    })
    const db = owner
    await until(async () => {
      try {
        await verifyOwner()
        return true
      } catch {
        return false
      }
    }, 'owned PostgreSQL')
    await verifyOwner()
    await owner.query(
      'CREATE SCHEMA district_admin; CREATE SCHEMA ban; CREATE TABLE ban.revisions (id uuid PRIMARY KEY)',
    )
    await owner.query(
      await readFile(
        new URL(
          '../../packages/prisma-client/prisma/migrations/0018_district_transfer_exceptions/migration.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    )
    await owner.query(
      await readFile(
        resolve(
          companion,
          'packages/prisma-client/prisma/migrations/0017_ban_report_events/migration.sql',
        ),
        'utf8',
      ),
    )
    await owner.query(`CREATE ROLE exception_service LOGIN PASSWORD '${password}';
      CREATE ROLE report_service LOGIN PASSWORD '${password}';
      GRANT USAGE ON SCHEMA district_admin TO exception_service;
      GRANT SELECT, INSERT, DELETE ON district_admin.authorized_cog TO exception_service;
      GRANT SELECT, INSERT, UPDATE, DELETE ON district_admin.exception_event_outbox TO exception_service;
      GRANT USAGE ON SCHEMA ban_report TO report_service;
      GRANT SELECT, INSERT ON ban_report.event TO report_service`)

    const rabbit = container('rabbit', 'rabbitmq:3.13-management', '/var/lib/rabbitmq', '5672', [
      'RABBITMQ_DEFAULT_USER=cross_test',
      `RABBITMQ_DEFAULT_PASS=${password}`,
      `RABBITMQ_DEFAULT_VHOST=${prefix}`,
      'RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=+S 2:2 +SDcpu 1 +SDio 1',
      'RABBITMQ_CTL_ERL_ARGS=+S 1:1 +SDcpu 1 +SDio 1',
    ])
    await until(async () => {
      try {
        docker(
          'exec',
          '--user',
          'rabbitmq',
          rabbit.id,
          'rabbitmq-diagnostics',
          '-q',
          'check_running',
        )
        return true
      } catch {
        return false
      }
    }, 'owned RabbitMQ')
    const connection = (role: string) =>
      `postgresql://${role}:${password}@127.0.0.1:${pg.boundPort}/${database}`
    const rabbitEnvironment = {
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: String(rabbit.boundPort),
      RABBITMQ_USER: 'cross_test',
      RABBITMQ_PASSWORD: password,
      RABBITMQ_VHOST: prefix,
      BAN_REPORT_NAMESPACE: prefix,
      BAN_REPORT_EXCHANGE: `${prefix}.events`,
    }
    const internal = startProcess(root, 'apps/ban-district-admin/src/exception-server.ts', {
      PG_URL: connection('exception_service'),
      DISTRICT_ADMIN_INTERNAL_TOKEN: token,
      DISTRICT_ADMIN_HTTP_HOST: '127.0.0.1',
      DISTRICT_ADMIN_HTTP_PORT: '0',
    })
    processes.push(internal)
    await ready(internal, 'district-admin HTTP: http://127.0.0.1:')
    const internalUrl = internal
      .output()
      .match(/district-admin HTTP: (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    assert.ok(internalUrl)
    const app = express()
    app.use(
      '/api/district/authorized/cogs',
      districtExceptionsRouterFromEnvironment({
        DISTRICT_ADMIN_INTERNAL_URL: internalUrl,
        DISTRICT_ADMIN_INTERNAL_TOKEN: token,
        BAN_API_AUTHORIZED_TOKENS: publicToken,
      }),
    )
    app.use(express.json({ limit: '20mb' }))
    gateway = createServer(app)
    await new Promise<void>((done, reject) => {
      gateway?.once('error', reject)
      gateway?.listen(0, '127.0.0.1', done)
    })
    const address = gateway.address()
    assert.ok(address && typeof address === 'object')
    const publicUrl = `http://127.0.0.1:${address.port}/api/district/authorized/cogs`
    const mutate = (method: string, cogs: string[]) =>
      fetch(publicUrl, {
        method,
        headers: { authorization: `Token ${publicToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(cogs),
      })
    const relay = startProcess(root, 'apps/ban-district-admin/src/exception-relay.ts', {
      PG_URL: connection('exception_service'),
      ...rabbitEnvironment,
    })
    processes.push(relay)
    await ready(relay, 'district-admin notifications: ready')
    let captured: { id: string; event: Record<string, unknown> } | undefined
    await t.test('retains the real outbox when no collector queue is routable', async () => {
      const response = await mutate('POST', ['96001', '96001'])
      assert.equal(response.status, 201)
      assert.deepEqual((await response.json()).response, {
        insertedCount: 1,
        alreadyExist: 0,
        duplicatesInRequest: 1,
      })
      await ready(relay, 'notification-pending')
      const { rows } = await db.query('SELECT id,event FROM district_admin.exception_event_outbox')
      assert.equal(rows.length, 1)
      captured = rows[0]
      assert.equal(captured?.event.type, 'district.exception.added')
      assert.equal(captured?.event.revisionId, undefined)
    })
    const collector = startProcess(companion, 'apps/ban-report/src/worker.ts', {
      PG_URL: connection('report_service'),
      BAN_REPORT_INTERNAL_TOKEN: reportToken,
      ...rabbitEnvironment,
    })
    processes.push(collector)
    await ready(collector, 'ban-report: worker ready')
    const eventRows = () =>
      db.query('SELECT event_id,payload FROM ban_report.event ORDER BY created_at')
    const settled = async () => {
      if (
        (await db.query('SELECT count(*)::int AS count FROM district_admin.exception_event_outbox'))
          .rows[0].count !== 0
      )
        return false
      const lines = docker(
        'exec',
        '--user',
        'rabbitmq',
        rabbit.id,
        'rabbitmqctl',
        'list_queues',
        '-p',
        prefix,
        'name',
        'messages',
        'messages_unacknowledged',
      ).split('\n')
      return lines.some((line) => line === `${prefix}.collect\t0\t0`)
    }
    await t.test(
      'consumes the actual added event in the real report worker without fake revision',
      async () => {
        await until(async () => (await eventRows()).rows.length === 1, 'stored added event')
        await until(settled, 'acknowledged publication')
        assert.deepEqual((await eventRows()).rows[0].payload, captured?.event)
        assert.equal(
          (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
          0,
        )
      },
    )
    await t.test(
      'deduplicates a controlled wire replay and emits no event for HTTP no-op',
      async () => {
        await verifyOwner()
        assert.ok(captured)
        await db.query(
          'INSERT INTO district_admin.exception_event_outbox (id,event) VALUES ($1::uuid,$2::jsonb)',
          [captured.id, JSON.stringify(captured.event)],
        )
        await until(settled, 'controlled replay acknowledgement')
        assert.equal((await eventRows()).rows.length, 1)
        const replay = await mutate('POST', ['96001'])
        assert.deepEqual((await replay.json()).response, {
          insertedCount: 0,
          alreadyExist: 1,
          duplicatesInRequest: 0,
        })
        assert.equal(
          (
            await db.query(
              'SELECT count(*)::int AS count FROM district_admin.exception_event_outbox',
            )
          ).rows[0].count,
          0,
        )
      },
    )
    await t.test('consumes removal and refuses unauthenticated or invalid changes', async () => {
      const response = await mutate('DELETE', ['96001', '96001', '96002'])
      assert.equal(response.status, 200)
      assert.deepEqual((await response.json()).response, {
        deletedCount: 1,
        notFound: 1,
        duplicatesInRequest: 1,
      })
      await until(async () => (await eventRows()).rows.length === 2, 'stored removed event')
      await until(settled, 'acknowledged removal')
      const events = (await eventRows()).rows
      assert.equal(events[1].payload.type, 'district.exception.removed')
      assert.equal(events[1].payload.cog, '96001')
      assert.notEqual(events[0].event_id, events[1].event_id)
      assert.deepEqual((await (await fetch(publicUrl)).json()).response, [])
      assert.equal((await fetch(`${internalUrl}/internal/district/authorized/cogs`)).status, 401)
      assert.equal(
        (
          await fetch(publicUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '["96001"]',
          })
        ).status,
        401,
      )
      assert.equal((await mutate('POST', ['invalid'])).status, 400)
      assert.equal(
        (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
        0,
      )
    })
    await t.test(
      'delivers real added and removed events to an explicitly allowed local webhook',
      {
        skip: !webhookCompanion,
      },
      async () => {
        assert.ok(webhookCompanion)
        await collector.stop()
        await verifyOwner()
        await db.query(`CREATE TABLE ban.subscribers (
        id uuid PRIMARY KEY, "subscriptionName" varchar(255), "webhookUrl" varchar(500) NOT NULL UNIQUE,
        "districtsToFollow" varchar(255)[] DEFAULT ARRAY[]::varchar[],
        "statusesToFollow" varchar(255)[] DEFAULT ARRAY['error','warning']::varchar[],
        "isActive" boolean NOT NULL DEFAULT true, "createdBy" varchar(255),
        "createdByEmail" varchar(255), "createdAt" timestamptz NOT NULL)`)
        await db.query(
          await readFile(
            resolve(
              webhookCompanion.directory,
              'packages/prisma-client/prisma/migrations/0019_ban_report_delivery/migration.sql',
            ),
            'utf8',
          ),
        )
        await db.query(`GRANT USAGE ON SCHEMA ban TO report_service;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ban.subscribers TO report_service;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ban_report.delivery TO report_service`)
        const received: { key: string | undefined; body: { text: string } }[] = []
        receiver = createServer((request, response) => {
          void (async () => {
            assert.equal(request.method, 'POST')
            assert.equal(request.url, '/hook')
            assert.equal(request.headers['content-type'], 'application/json')
            let body = ''
            for await (const chunk of request) body += chunk.toString('utf8')
            assert.ok(body.length < 128 * 1024)
            const parsed = JSON.parse(body)
            assert.equal(typeof parsed.text, 'string')
            received.push({
              key: request.headers['idempotency-key'] as string | undefined,
              body: parsed,
            })
            response.writeHead(204)
            response.end()
          })().catch(() => {
            response.writeHead(400)
            response.end()
          })
        })
        await new Promise<void>((done, reject) => {
          receiver?.once('error', reject)
          receiver?.listen(0, '127.0.0.1', done)
        })
        const receiverAddress = receiver.address()
        assert.ok(receiverAddress && typeof receiverAddress === 'object')
        const receiverOrigin = `http://127.0.0.1:${receiverAddress.port}`
        exceptionDirectory = await realpath(
          await mkdtemp(resolve(tmpdir(), 'ban-district-report-')),
        )
        exceptionFile = resolve(exceptionDirectory, 'destination-exceptions.json')
        await writeFile(
          exceptionFile,
          JSON.stringify([{ origin: receiverOrigin, addresses: ['127.0.0.1'] }]),
          { encoding: 'utf8', flag: 'wx', mode: 0o600 },
        )
        const reportEnvironment = {
          PG_URL: connection('report_service'),
          BAN_REPORT_INTERNAL_TOKEN: reportToken,
          BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE: exceptionFile,
          ...rabbitEnvironment,
        }
        const reportServer = startProcess(
          webhookCompanion.directory,
          'apps/ban-report/src/index.ts',
          {
            ...reportEnvironment,
            BAN_REPORT_HOST: '127.0.0.1',
            BAN_REPORT_PORT: '0',
          },
        )
        processes.push(reportServer)
        await ready(reportServer, 'ban-report: http://127.0.0.1:')
        const reportUrl = reportServer
          .output()
          .match(/ban-report: (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
        assert.ok(reportUrl)
        const headers = {
          authorization: `Token ${reportToken}`,
          'content-type': 'application/json',
          'x-ban-account-id': 'fictional-test-account',
          'x-ban-account-role': 'user',
        }
        const subscription = {
          subscriptionName: 'Fictional registry notifications',
          webhookUrl: `${receiverOrigin}/hook`,
          statusesToFollow: ['info'],
          districtsToFollow: ['96001'],
        }
        const refused = await fetch(`${reportUrl}/internal/alerts/subscribers`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ...subscription,
            webhookUrl: `http://127.0.0.2:${receiverAddress.port}/hook`,
          }),
        })
        assert.equal(refused.status, 400, 'Only the exact configured origin/IP is allowed')
        const created = await fetch(`${reportUrl}/internal/alerts/subscribers`, {
          method: 'POST',
          headers,
          body: JSON.stringify(subscription),
        })
        assert.equal(created.status, 201)
        const subscriptionId = (await created.json()).response.id
        assert.match(subscriptionId, /^[a-f0-9-]{36}$/)
        const deliveryWorker = startProcess(
          webhookCompanion.directory,
          'apps/ban-report/src/worker.ts',
          reportEnvironment,
        )
        processes.push(deliveryWorker)
        await ready(deliveryWorker, 'ban-report: worker ready')
        assert.equal((await mutate('POST', ['96001'])).status, 201)
        await until(async () => received.length === 1, 'added webhook receipt')
        assert.equal((await mutate('DELETE', ['96001'])).status, 200)
        await until(async () => received.length === 2, 'removed webhook receipt')
        await until(settled, 'acknowledged webhook events')
        await until(
          async () =>
            (
              await db.query(
                "SELECT count(*)::int AS count FROM ban_report.delivery WHERE state='delivered' AND http_status=204",
              )
            ).rows[0].count === 2,
          'persisted webhook outcomes',
        )
        assert.match(received[0].body.text, /96001/)
        assert.match(received[0].body.text, /ajoutée/)
        assert.match(received[1].body.text, /retirée/)
        for (const receipt of received) assert.doesNotMatch(receipt.body.text, /Revision:/)
        const deliveries = (
          await db.query('SELECT id,attempts FROM ban_report.delivery ORDER BY created_at')
        ).rows
        assert.deepEqual(
          received.map((row) => row.key).sort(),
          deliveries.map((row) => row.id).sort(),
        )
        assert.deepEqual(
          deliveries.map((row) => row.attempts),
          [1, 1],
        )
        assert.equal(
          (await db.query('SELECT count(*)::int AS count FROM ban.revisions')).rows[0].count,
          0,
        )
        const events = (await eventRows()).rows
        assert.equal(events.length, 4)
        await verifyOwner()
        await db.query(
          'INSERT INTO district_admin.exception_event_outbox (id,event) VALUES ($1::uuid,$2::jsonb)',
          [events[2].event_id, JSON.stringify(events[2].payload)],
        )
        await until(settled, 'webhook replay acknowledgement')
        assert.equal((await eventRows()).rows.length, 4)
        assert.equal(
          (await db.query('SELECT count(*)::int AS count FROM ban_report.delivery')).rows[0].count,
          2,
        )
        assert.equal(received.length, 2)
        const removed = await fetch(`${reportUrl}/internal/alerts/subscription/${subscriptionId}`, {
          method: 'DELETE',
          headers,
        })
        assert.equal(removed.status, 200)
      },
    )
    if (process.argv.includes('--review')) {
      console.info(`Internal review origin: ${internalUrl}`)
      console.info(`Public review URL: ${publicUrl}`)
      console.info(`Fictional client token: ${publicToken}`)
      console.info(`Fictional internal token: ${token}`)
      const terminal = createInterface({ input: process.stdin, output: process.stdout })
      await new Promise<void>((done) =>
        terminal.question(
          'Entrée pour arrêter les processus et retirer les ressources dédiées.\n',
          () => done(),
        ),
      )
      terminal.close()
    }
  } finally {
    if (gateway) {
      const activeGateway = gateway
      await new Promise<void>((done, reject) =>
        activeGateway.close((error) => (error ? reject(error) : done())),
      )
    }
    for (const handle of processes.reverse()) await handle.stop()
    if (receiver) {
      const activeReceiver = receiver
      await new Promise<void>((done, reject) =>
        activeReceiver.close((error) => (error ? reject(error) : done())),
      )
    }
    await owner?.end()
    for (const resource of containers.reverse()) {
      inspectOwned(resource)
      docker('rm', '--force', resource.id)
    }
    if (exceptionDirectory && exceptionFile) {
      assert.equal(await realpath(exceptionDirectory), exceptionDirectory)
      assert.equal(resolve(exceptionDirectory, 'destination-exceptions.json'), exceptionFile)
      await unlink(exceptionFile)
      await rmdir(exceptionDirectory)
    }
    console.info('Verified dedicated containers and own application processes removed')
  }
})
