import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { Pool } from 'pg'

import { prepareReportDatabase } from '../support/report-database.js'

// Transverse on purpose: this opt-in contract exercises the four built services,
// HTTP authentication, real RabbitMQ deliveries, PostgreSQL and a local artifact.
const root = fileURLToPath(new URL('../../', import.meta.url))
const execute = promisify(execFile)
const fixture = path.join(root, 'apps/bal-parser/src/reports/fixtures/reports-cocorico.1.5.csv')
const district = 'e2b5c142-3eb3-4d07-830a-3d1a59195dfd'
const firstAddress = '03fb190a-cf5b-4f48-a1ab-7caa4d10e157'
const user = 'ban_reports_test'
const password = 'ban-reports-test-only'
const database = 'ban_reports_validation_tmp'
const ownerLabel = 'ban.reports.pipeline-owner'

const docker = async (args: string[]) =>
  (
    await execute('docker', args, {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    })
  ).stdout.trim()

const freePort = async () => {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return address.port
}

const businessSnapshot = async (pool: Pool) =>
  (
    await pool.query(`SELECT jsonb_build_object(
  'districts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM ban.district d),
  'toponyms',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ban.common_toponym t),
  'addresses',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM ban.address a)) AS data`)
  ).rows[0].data

test('signalements HTTP vers PostgreSQL et exports via quatre services et RabbitMQ', {
  timeout: 240_000,
}, async (t) => {
  assert.equal(
    process.env.RUN_REPORT_PIPELINE_TESTS,
    '1',
    'Explicit RUN_REPORT_PIPELINE_TESTS=1 is required',
  )
  assert.match(process.version, /^v24\./, 'Use the project Node.js 24 runtime')
  assert.equal(
    existsSync(path.join(root, '.env')),
    false,
    'Run this isolated suite from a checkout without a personal .env',
  )
  const entries = {
    parser: 'apps/bal-parser/dist/index.js',
    writer: 'apps/ban-core-writer/dist/reports/main.js',
    exporter: 'apps/ban-core-exporter/dist/index.js',
    api: 'apps/ban-core-api/dist/index.js',
  }
  for (const entry of Object.values(entries)) {
    assert.ok(existsSync(path.join(root, entry)), `Build ${entry} before running the pipeline`)
  }
  const owner = randomUUID()
  const cookie = owner.replaceAll('-', '')
  const serverErlangArgs = `+S 2:2 +SDcpu 1 +SDio 1 -setcookie ${cookie}`
  const containers: string[] = []
  const processes: { name: string; child: ChildProcess; output: string }[] = []
  let pool: Pool | undefined
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ban-report-pipeline-'))
  const outputDirectory = path.join(directory, 'exports')
  const token = randomBytes(24).toString('base64url')
  const secondToken = randomBytes(24).toString('base64url')
  const source = 'pipeline-fixture'
  const secondSource = 'pipeline-reimport-fixture'
  const checkChildren = () => {
    for (const entry of processes) {
      assert.equal(entry.child.exitCode, null, `${entry.name} exited before completion`)
      assert.equal(entry.child.signalCode, null, `${entry.name} was interrupted`)
    }
  }
  const until = async <T,>(
    description: string,
    operation: () => Promise<T | undefined>,
    timeout = 45_000,
  ): Promise<T> => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      t.signal.throwIfAborted()
      checkChildren()
      const value = await operation()
      if (value !== undefined) return value
      await delay(150, undefined, { signal: t.signal })
    }
    throw new Error(`Timed out while waiting for ${description}`)
  }
  const bindingPort = async (container: string, port: string) => {
    const binding = await docker(['port', container, port])
    assert.match(binding, /^127\.0\.0\.1:\d+$/)
    return Number(binding.split(':')[1])
  }
  const launch = (name: string, entry: string, env: NodeJS.ProcessEnv) => {
    const child = spawn(process.execPath, [path.join(root, entry)], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const item = { name, child, output: '' }
    // Keep diagnostics bounded and private. Never echo headers, SQL or submitted data.
    const capture = (chunk: Buffer) => {
      item.output = (item.output + chunk).slice(-16_384)
    }
    child.stdout?.on('data', capture)
    child.stderr?.on('data', capture)
    processes.push(item)
  }
  try {
    const postgres = await docker([
      'run',
      '--detach',
      '--name',
      `ban-report-pipeline-pg-${owner.slice(0, 12)}`,
      '--label',
      `${ownerLabel}=${owner}`,
      '--publish',
      '127.0.0.1::5432',
      '--env',
      `POSTGRES_DB=${database}`,
      '--env',
      `POSTGRES_USER=${user}`,
      '--env',
      `POSTGRES_PASSWORD=${password}`,
      'postgres:17-alpine',
    ])
    containers.push(postgres)
    const pgPort = await bindingPort(postgres, '5432/tcp')
    pool = new Pool({
      host: '127.0.0.1',
      port: pgPort,
      database,
      user,
      password,
      connectionTimeoutMillis: 1000,
      max: 5,
    })
    const sql = pool
    await until(
      'dedicated PostgreSQL',
      async () => {
        try {
          await sql.query('SELECT 1')
          return true
        } catch {
          return undefined
        }
      },
      30_000,
    )
    await prepareReportDatabase(sql)
    await sql.query(`INSERT INTO ban.report_source(id,label) VALUES ($1,$2),($3,$4)`, [
      source,
      'Producteur fictif pipeline',
      secondSource,
      'Autre producteur fictif pipeline',
    ])
    for (const [value, sourceId] of [
      [token, source],
      [secondToken, secondSource],
    ]) {
      await sql.query(
        `INSERT INTO ban.report_token(token_hash,source_id,permissions)
        VALUES ($1,$2,ARRAY['submit','read'])`,
        [createHash('sha256').update(value).digest('hex'), sourceId],
      )
    }
    const initialBusinessState = await businessSnapshot(sql)

    const rabbit = await docker([
      'run',
      '--detach',
      '--name',
      `ban-report-pipeline-mq-${owner.slice(0, 12)}`,
      '--user',
      '999:999',
      '--label',
      `${ownerLabel}=${owner}`,
      '--publish',
      '127.0.0.1::5672',
      '--tmpfs',
      '/var/lib/rabbitmq:uid=999,gid=999,mode=0700',
      '--env',
      `RABBITMQ_DEFAULT_USER=${user}`,
      '--env',
      `RABBITMQ_DEFAULT_PASS=${password}`,
      '--env',
      `RABBITMQ_ERLANG_COOKIE=${cookie}`,
      '--env',
      `RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=${serverErlangArgs}`,
      '--env',
      `RABBITMQ_CTL_ERL_ARGS=+S 1:1 -setcookie ${cookie}`,
      'rabbitmq:3.13-management',
    ])
    containers.push(rabbit)
    const amqpPort = await bindingPort(rabbit, '5672/tcp')
    await until(
      'dedicated RabbitMQ',
      async () => {
        try {
          await docker(['exec', rabbit, 'rabbitmq-diagnostics', '-q', 'check_running'])
          return true
        } catch {
          return undefined
        }
      },
      60_000,
    )
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      NODE_OPTIONS: '',
      PG_URL: `postgresql://${user}:${password}@127.0.0.1:${pgPort}/${database}`,
      PG_HOST: '127.0.0.1',
      PG_PORT: String(pgPort),
      PG_DB: database,
      PG_USER: user,
      PG_PASSWORD: password,
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: String(amqpPort),
      RABBITMQ_USER: user,
      RABBITMQ_PASSWORD: password,
      MONGO_HOST: '127.0.0.1',
      MONGO_PORT: '1',
      MONGO_DB: 'unused_pipeline_fixture',
      REPORT_MONGO_ENABLED: 'false',
      HOST: '127.0.0.1',
      PORT: String(port),
      EXPORT_STORAGE: 'local',
      EXPORT_OUTPUT_DIR: outputDirectory,
    }
    for (const [name, entry] of Object.entries(entries)) launch(name, entry, env)
    const request = async (route: string, options: RequestInit = {}, key = token) => {
      const response = await fetch(new URL(route, base), {
        ...options,
        headers: { Authorization: `Bearer ${key}`, ...options.headers },
        redirect: 'error',
        signal: AbortSignal.any([t.signal, AbortSignal.timeout(5_000)]),
      })
      const data = (await response.json()) as { response: Record<string, unknown> }
      return { status: response.status, body: data.response }
    }
    await until('authenticated API', async () => {
      try {
        const response = await request('/api/change-reports?commune_insee=96001')
        return response.status === 200 ? true : undefined
      } catch {
        return undefined
      }
    })

    const waitImport = async (id: string, key = token) =>
      until('import completion', async () => {
        const response = await request(`/api/change-reports/imports/${id}`, {}, key)
        assert.equal(response.status, 200)
        return ['success', 'partial', 'error'].includes(String(response.body.status))
          ? response.body
          : undefined
      })
    await t.test('importe les sept signalements CSV sans modifier les objets BAN', async () => {
      const submitted = await request('/api/change-reports/imports', {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv' },
        body: await readFile(fixture, 'utf8'),
      })
      assert.equal(submitted.status, 202)
      const finished = await waitImport(String(submitted.body.id))
      assert.equal(finished.status, 'success')
      assert.equal(finished.accepted, 7)
      const listed = await request('/api/change-reports?commune_insee=96001&limit=100')
      assert.equal(listed.status, 200)
      const items = listed.body.items as { sourceId: string }[]
      assert.equal(items.length, 7)
      assert.ok(items.every((item) => item.sourceId === source))
      assert.deepEqual(await businessSnapshot(sql), initialBusinessState)
      const outside = await request('/api/change-reports?commune_insee=96002')
      assert.deepEqual(outside.body.items, [])
    })

    let jsonReportId: string
    await t.test('authentifie JSON et suit automatiquement son obsolescence', async () => {
      const submitted = await request('/api/change-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'address',
          operation: 'update',
          targetId: firstAddress,
          districtId: district,
          externalRef: 'pipeline-json',
          author: 'Organisation fictive',
          changes: { number: 99 },
        }),
      })
      assert.equal(submitted.status, 202)
      const finished = await waitImport(String(submitted.body.id))
      assert.equal(finished.status, 'success')
      assert.equal(finished.accepted, 1)
      const other = await request(
        `/api/change-reports/imports/${submitted.body.id}`,
        {},
        secondToken,
      )
      assert.equal(other.status, 404)
      assert.deepEqual(await businessSnapshot(sql), initialBusinessState)
      const listed = await request('/api/change-reports?commune_insee=96001&limit=100')
      const items = listed.body.items as { id: string; externalRef: string }[]
      assert.equal(items.length, 8)
      const jsonReport = items.find((item) => item.externalRef === 'pipeline-json')
      assert.ok(jsonReport)
      jsonReportId = jsonReport.id
      await sql.query('UPDATE ban.address SET number=99 WHERE id=$1', [firstAddress])
      const obsolete = await until('report obsolescence', async () => {
        const response = await request(`/api/change-reports/${jsonReportId}`)
        return response.body.status === 'obsolete' ? response.body : undefined
      })
      assert.ok(Number(obsolete.revision) >= 2)
    })

    let differential = ''
    await t.test('produit les FULL et DIFF dédiés avec suivi et fichier complet', async () => {
      for (const kind of ['full', 'diff']) {
        const submitted = await request(`/api/data/change-reports/${kind}/96`)
        assert.equal(submitted.status, 202)
        const id = String(submitted.body.id)
        const job = await until('export completion', async () => {
          const response = await request(`/api/change-reports/exports/${id}`)
          assert.equal(response.status, 200)
          if (response.body.status === 'error') throw new Error('Report export failed')
          return response.body.status === 'success' ? response.body : undefined
        })
        const report = job.report as {
          output: { storage: string; path: string }
          stats: { count: number }
        }
        assert.equal(report.output.storage, 'local')
        assert.equal(report.stats.count, 8)
        const relative = path.relative(outputDirectory, report.output.path)
        assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative))
        const body = await readFile(report.output.path, 'utf8')
        const lines = body
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        assert.equal(lines.length, 10)
        assert.equal(lines[0].meta.format, 'ban-change-reports')
        assert.equal(lines[0].meta.exportType, kind)
        assert.equal(lines.at(-1).meta.note, 'stream-end')
        assert.equal(lines.at(-1).meta.stats.count, 8)
        assert.ok(lines.slice(1, -1).every((line) => line.report.sourceId === source))
        assert.equal(
          lines.find((line) => line.report?.id === jsonReportId).report.status,
          'obsolete',
        )
        if (kind === 'diff') {
          differential = body
          assert.ok(
            lines
              .slice(1, -1)
              .every((line) => ['toCreate', 'toUpdate', 'toDisable'].includes(line.event)),
          )
        }
      }
    })

    await t.test('réimporte le DIFF sous la source du nouveau token', async () => {
      const submitted = await request(
        '/api/change-reports/imports',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-ndjson' },
          body: differential,
        },
        secondToken,
      )
      assert.equal(submitted.status, 202)
      const finished = await waitImport(String(submitted.body.id), secondToken)
      assert.equal(finished.status, 'success')
      assert.equal(finished.accepted, 8)
      const count = await sql.query(
        `SELECT count(*)::integer AS count FROM ban.change_report
        WHERE source_id=$1`,
        [secondSource],
      )
      assert.equal(count.rows[0].count, 8)
    })
  } finally {
    for (const entry of processes) entry.child.kill('SIGTERM')
    await Promise.all(
      processes.map(async (entry) => {
        for (let attempt = 0; attempt < 30; attempt++) {
          if (entry.child.exitCode !== null || entry.child.signalCode !== null) return
          await delay(100)
        }
        entry.child.kill('SIGKILL')
      }),
    )
    await pool?.end()
    for (const container of containers.reverse()) {
      let label: string
      try {
        label = await docker([
          'inspect',
          '--format',
          `{{index .Config.Labels "${ownerLabel}"}}`,
          container,
        ])
      } catch (error) {
        if (String((error as { stderr?: string }).stderr).includes('no such object')) continue
        // biome-ignore lint/correctness/noUnsafeFinally: Une identité invérifiable doit faire échouer le nettoyage plutôt que toucher une ressource inconnue.
        throw error
      }
      assert.equal(label, owner, 'Refuse cleanup of a container not owned by this test')
      await docker(['rm', '--force', '--volumes', container])
    }
    await rm(directory, { recursive: true, force: true })
  }
})
