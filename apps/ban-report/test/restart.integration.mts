// Essai transversal des plans Docker et de la topologie réelle, sans lancer les autres services.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import rascal from 'rascal'

import { publishConfirmed, reportTopology } from '@ban/rabbitmq/report'

import { createReportRabbitConfig } from '../src/rabbitmq.config.js'

assert.equal(process.env.RUN_BAN_REPORT_RESTART_TESTS, '1')
if (process.env.DOCKER_HOST) assert.match(process.env.DOCKER_HOST, /^unix:/)
const id = `report${randomUUID().replaceAll('-', '')}`
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  PORT: '3000',
  BAN_REPORT_ENABLED: '0',
}
const run = (cmd: string, args: string[], input?: string) =>
  execFileSync(cmd, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    timeout: 90_000,
    stdio: 'pipe',
  }).trim()
const docker = (...args: string[]) => run('docker', args)
const file = 'isolated.json'
const compose = (...args: string[]) => docker('compose', '-p', id, '-f', file, ...args)
const cwd = mkdtempSync(join(tmpdir(), id))
const volume = `${id}_rabbitmq_data`
const label = { 'ban.test': id }
const names = reportTopology()
const user = 'fixture'
const password = randomUUID()
let broker: Awaited<ReturnType<typeof rascal.BrokerAsPromised.create>> | undefined
let created = false
let previous = ''

function checkVolume() {
  const [v] = JSON.parse(docker('volume', 'inspect', volume))
  assert.equal(v.Name, volume)
  assert.equal(v.Labels['ban.test'], id)
}

function inspect(cid: string) {
  const [c] = JSON.parse(docker('inspect', cid))
  assert.equal(c.Config.Labels['ban.test'], id)
  assert.equal(c.Config.Labels['com.docker.compose.project'], id)
  assert.equal(c.Name, `/${id}`)
  assert.equal(c.Config.Hostname, 'rabbitmq')
  assert.equal(c.Mounts.length, 1)
  assert.equal(c.Mounts[0].Name, volume)
  assert.equal(c.Mounts[0].Destination, '/var/lib/rabbitmq')
  return c
}

async function stop() {
  await broker?.shutdown()
  broker = undefined
  const cid = compose('ps', '--all', '--quiet', 'rabbitmq')
  if (cid) inspect(cid)
  compose('down')
}

async function restart(enabled: boolean) {
  env.BAN_REPORT_ENABLED = enabled ? '1' : '0'
  const plan = run('bash', [resolve('scripts/deploy-prod.sh'), 'fixture', 'plan'])
  assert.equal(plan.includes('  ban-report-worker:'), enabled)
  const yaml = plan
    .slice(plan.indexOf('services:\n'))
    .split('\n---')[0]
    .replaceAll('[masqué]', 'fixture')
  const config = JSON.parse(
    run('docker', ['compose', '-p', id, '-f', '-', 'config', '--format', 'json'], yaml),
  )
  const rabbit = config.services.rabbitmq
  assert.equal(rabbit.image, 'rabbitmq:3-management')
  assert.equal(config.volumes.rabbitmq_data.name, volume)
  assert.equal(rabbit.volumes[0].source, 'rabbitmq_data')
  assert.equal(rabbit.hostname, 'rabbitmq')
  // Seulement le courtier du plan, sur ports loopback libres et réseau de test.
  writeFileSync(
    join(cwd, file),
    JSON.stringify({
      services: {
        rabbitmq: {
          image: rabbit.image,
          hostname: rabbit.hostname,
          container_name: id,
          labels: label,
          volumes: rabbit.volumes,
          stop_grace_period: rabbit.stop_grace_period,
          healthcheck: rabbit.healthcheck,
          ports: ['127.0.0.1::5672', '127.0.0.1::15672'],
          environment: { RABBITMQ_DEFAULT_USER: user, RABBITMQ_DEFAULT_PASS: password },
        },
      },
      volumes: { rabbitmq_data: { labels: label } },
      networks: { default: { labels: label } },
    }),
  )
  created = true
  compose('up', '--pull', 'never', '-d', '--wait', '--wait-timeout', '60')
  checkVolume()
  const cid = compose('ps', '--quiet', 'rabbitmq')
  assert.notEqual(cid, previous)
  previous = cid
  const info = inspect(cid)
  const port = (number: number) => {
    const [p] = info.NetworkSettings.Ports[`${number}/tcp`]
    assert.equal(p.HostIp, '127.0.0.1')
    return Number(p.HostPort)
  }
  run('bash', [
    '-c',
    'source "$1"; export COMPOSE_PROJECT_NAME="$2"; GEN_COMPOSE=isolated.json; check_rabbitmq_storage',
    'bash',
    resolve('scripts/report-compose.sh'),
    id,
  ])
  return { amqp: port(5672), http: port(15672) }
}

async function publish(port: number, event: string, initial = false) {
  const config = createReportRabbitConfig({
    protocol: 'amqp',
    hostname: '127.0.0.1',
    port,
    user,
    password,
  })
  const vhost = config.vhosts?.['/']
  assert.ok(vhost)
  vhost.publications = {
    ...vhost.publications,
    fixture: {
      exchange: names.exchange,
      routingKey: names.routingKey,
      confirm: true,
      options: { persistent: true, mandatory: true },
    },
  }
  broker = await rascal.BrokerAsPromised.create(config)
  broker.on('error', () => {})
  await publishConfirmed(broker, 'fixture', { event })
  if (initial) {
    await publishConfirmed(broker, 'reportRetry', { event: 'retry' }, { 'report-attempts': 1 })
    await publishConfirmed(broker, 'reportFailed', { event: 'failed' })
  }
}

async function receive(port: number, queue: string): Promise<string[]> {
  const result = await fetch(`http://127.0.0.1:${port}/api/queues/%2F/${queue}/get`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      count: 10,
      ackmode: 'ack_requeue_false',
      encoding: 'auto',
      truncate: 1024,
    }),
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(result.status, 200)
  const messages = (await result.json()) as {
    payload: string
    properties: { delivery_mode: number }
  }[]
  return messages.map((m) => {
    assert.equal(m.properties.delivery_mode, 2)
    return JSON.parse(m.payload).event
  })
}

try {
  assert.match(docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'), /^unix:/)
  assert.equal(docker('volume', 'ls', '--filter', `name=^${volume}$`, '-q'), '')
  assert.equal(docker('ps', '-aq', '--filter', `name=^/${id}$`), '')
  mkdirSync(join(cwd, 'apps/ban-core-api'), { recursive: true })
  mkdirSync(join(cwd, 'apps/ban-report'))
  writeFileSync(
    join(cwd, '.env.docker'),
    'PG_USER=test\nPG_PASSWORD=fictive\nPG_DB=fixture\nPG_HOST=postgres\nPG_PORT=5432\nRABBITMQ_HOST=rabbitmq\nRABBITMQ_USER=test\nRABBITMQ_PASSWORD=fictive\nRABBITMQ_PORT=5672\nMONGO_HOST=mongo\nMONGO_PORT=27017\n',
  )
  await publish((await restart(true)).amqp, 'before', true)
  await stop()
  checkVolume()
  await publish((await restart(false)).amqp, 'during')
  await stop()
  checkVolume()
  const { http } = await restart(true)
  // Laisser expirer le TTL réel puis vérifier le retour dans la file de collecte.
  const events: string[] = []
  const deadline = Date.now() + 45_000
  do {
    events.push(...(await receive(http, names.queue)))
    if (events.length >= 3) break
    await delay(500)
  } while (Date.now() < deadline)
  assert.deepEqual(await receive(http, names.retry), [])
  assert.deepEqual(events.sort(), ['before', 'during', 'retry'])
  assert.deepEqual(await receive(http, names.failed), ['failed'])
  console.info('PASS RabbitMQ: confirmed persistent messages across two container replacements')
} finally {
  if (created) {
    await stop()
    if (docker('volume', 'ls', '--filter', `name=^${volume}$`, '-q')) {
      checkVolume()
      docker('volume', 'rm', volume)
    }
  }
  rmSync(cwd, { recursive: true, force: true })
}
