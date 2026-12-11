/** Contrat transversal opt-in : PostgreSQL propriétaire, HTTP interne et façade HTTP réelle. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { createRequire } from 'node:module'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { Pool } from 'pg'

import { createExceptionServiceClient } from '../../apps/ban-core-api/src/routes/district-exceptions/client.js'
import { createDistrictExceptionsRouter } from '../../apps/ban-core-api/src/routes/district-exceptions/index.js'
import { createExceptionApi } from '../../apps/ban-district-admin/src/exception-api.js'
import { createExceptionHttpServer } from '../../apps/ban-district-admin/src/exception-server.js'
import { createExceptionRepository } from '../../apps/ban-district-admin/src/exceptions.js'

const enabled = process.env.RUN_DISTRICT_EXCEPTION_PIPELINE_TESTS === '1'
const express = createRequire(new URL('../../apps/ban-core-api/package.json', import.meta.url))(
  'express',
)
const docker = (...args: string[]) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
const listen = (server: Server) =>
  new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      assert.ok(address && typeof address === 'object')
      resolve(address.port)
    })
  })
const close = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })

test('owned PostgreSQL and HTTP exception contract', { skip: !enabled }, async (t) => {
  const suffix = randomBytes(6).toString('hex')
  const name = `ban-district-exceptions-${suffix}`
  const database = `ban_exceptions_${suffix}`
  const image = 'postgres:17-alpine'
  const label = `exceptions-${suffix}`
  const token = 'test-only-internal-token-0000000000000000'
  let containerId: string | undefined
  let owner: Pool | undefined
  let service: Pool | undefined
  let internal: Server | undefined
  let gateway: Server | undefined
  const inspectOwned = () => {
    assert.ok(containerId)
    const [state] = JSON.parse(docker('inspect', containerId))
    assert.equal(state.Id, containerId)
    assert.equal(state.Name, `/${name}`)
    assert.equal(state.Config.Labels['ban.district-exceptions.test'], label)
    assert.equal(state.Config.Image, image)
    assert.ok(state.HostConfig.Tmpfs['/var/lib/postgresql/data'])
    assert.ok(state.Mounts.every((mount: { Type: string }) => mount.Type !== 'volume'))
    const [binding] = state.NetworkSettings.Ports['5432/tcp']
    assert.equal(binding.HostIp, '127.0.0.1')
    return Number(binding.HostPort)
  }
  const verifyOwner = async () => {
    inspectOwned()
    assert.ok(owner)
    const { rows } = await owner.query(
      'SELECT current_database() AS database, current_user AS role',
    )
    assert.deepEqual(rows[0], { database, role: 'exception_owner' })
  }
  try {
    const endpoint = JSON.parse(
      docker('context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'),
    )
    assert.match(endpoint, /^unix:\/\//)
    if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:\/\//)
    docker('image', 'inspect', image)
    containerId = docker(
      'run',
      '--detach',
      '--pull=never',
      '--name',
      name,
      '--label',
      `ban.district-exceptions.test=${label}`,
      '--publish',
      '127.0.0.1::5432',
      '--tmpfs',
      '/var/lib/postgresql/data:rw',
      '--env',
      'POSTGRES_USER=exception_owner',
      '--env',
      'POSTGRES_PASSWORD=synthetic-only',
      '--env',
      `POSTGRES_DB=${database}`,
      image,
    )
    const port = inspectOwned()
    const connection = {
      host: '127.0.0.1',
      port,
      database,
      password: 'synthetic-only',
      connectionTimeoutMillis: 1000,
      statement_timeout: 10000,
      max: 4,
    }
    owner = new Pool({ ...connection, user: 'exception_owner' })
    const deadline = Date.now() + 20000
    while (true) {
      try {
        await verifyOwner()
        break
      } catch (error) {
        if (Date.now() > deadline) throw error
        await delay(100)
      }
    }
    await verifyOwner()
    await owner.query('CREATE SCHEMA district_admin')
    const migration = await readFile(
      new URL(
        '../../packages/prisma-client/prisma/migrations/0018_district_transfer_exceptions/migration.sql',
        import.meta.url,
      ),
      'utf8',
    )
    await owner.query(migration)
    await owner.query("CREATE ROLE exception_service LOGIN PASSWORD 'synthetic-only'")
    await owner.query('GRANT USAGE ON SCHEMA district_admin TO exception_service')
    await owner.query('GRANT SELECT ON district_admin.authorized_cog TO exception_service')
    await owner.query(
      "INSERT INTO district_admin.authorized_cog (cog) VALUES ('96002'),('2A999'),('96001')",
    )
    service = new Pool({ ...connection, user: 'exception_service' })
    internal = createExceptionHttpServer(
      createExceptionApi(createExceptionRepository(service), token),
    )
    const internalPort = await listen(internal)
    const app = express()
    const configuration = { origin: `http://127.0.0.1:${internalPort}`, token }
    app.use(
      '/api/district/authorized/cogs',
      createDistrictExceptionsRouter(createExceptionServiceClient(configuration)),
    )
    gateway = (await import('node:http')).createServer(app)
    const gatewayPort = await listen(gateway)
    const publicUrl = `http://127.0.0.1:${gatewayPort}/api/district/authorized/cogs`

    await t.test(
      'preserves public reads while the internal service requires its own token',
      async () => {
        const list = await fetch(publicUrl)
        assert.equal(list.status, 200)
        const body = await list.json()
        assert.deepEqual(body.response, ['2A999', '96001', '96002'])
        assert.equal(body.message, 'Authorized COGs successfully retrieved')
        assert.equal(
          (await fetch(`${configuration.origin}/internal/district/authorized/cogs`)).status,
          401,
        )
        const absent = await (await fetch(`${publicUrl}/unknown`)).json()
        assert.deepEqual(absent.response, { cog: 'unknown', isAuthorized: false })
        const present = await (await fetch(`${publicUrl}/96001`)).json()
        assert.deepEqual(present.response, { cog: '96001', isAuthorized: true })
      },
    )

    await t.test('does not confer BAN or registry write privileges to a read role', async () => {
      assert.ok(service)
      await assert.rejects(
        service.query("DELETE FROM district_admin.authorized_cog WHERE cog='96001'"),
        /permission denied/,
      )
      const { rows } = await service.query(
        'SELECT cog FROM district_admin.authorized_cog ORDER BY cog',
      )
      assert.equal(rows.length, 3)
    })

    await t.test(
      'keeps transport failures generic without changing historical error codes',
      async () => {
        assert.ok(internal)
        await close(internal)
        internal = undefined
        const failure = await fetch(publicUrl)
        assert.equal(failure.status, 500)
        const body = await failure.json()
        assert.equal(body.message, 'Internal server error')
        assert.deepEqual(body.response, {})
        assert.ok(!JSON.stringify(body).includes(token))
      },
    )
  } finally {
    if (gateway) await close(gateway)
    if (internal) await close(internal)
    await service?.end()
    await owner?.end()
    if (containerId) {
      inspectOwned()
      docker('rm', '--force', containerId)
    }
  }
})
