import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const image = 'rabbitmq:3.13-management'
const label = 'fr.ban-platform.recette-bal-parser'
const downstream = ['ban.beautifier', 'ban.target-key', 'ban.old-district', 'ban.postal-code']
const destinations = ['ban.ban-district-admin']
const legacyQueue = 'ban.orchestrator'
const parsedRoute = 'bal.parsed'
const vhost = '%2F'
const exchange = `/api/exchanges/${vhost}/ban.pipeline`
const queue = (name) => `/api/queues/${vhost}/${name}`
const binding = (name) => `/api/bindings/${vhost}/e/ban.pipeline/q/${name}`

const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 20_000 }).trim()

async function waitFor(check, description, timeoutMs) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    if (await check()) return
    await pause(250)
  }
  assert.fail(description)
}

test('RabbitMQ delivers only to district administration and retries an unroutable upload', {
  timeout: 150_000,
}, async (t) => {
  const parserEntry = new URL('../dist/index.js', import.meta.url)
  assert.ok(existsSync(parserEntry), 'Build @ban/bal-parser before running this test')
  assert.ok(!existsSync(new URL('../../../.env', import.meta.url)), 'Use a worktree without .env')
  const dockerHost =
    !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST
      ? process.env.DOCKER_HOST
      : docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
  assert.ok(dockerHost.startsWith('unix://'), 'Use a local Docker daemon on a Unix socket')

  const name = `ban-bal-parser-test-${randomUUID()}`
  const user = 'bal_test'
  const password = randomBytes(18).toString('hex')
  let parser
  let containerId
  t.after(async () => {
    if (parser?.pid && parser.exitCode === null && parser.signalCode === null) {
      const exit = once(parser, 'exit')
      parser.kill()
      await exit
    }

    if (!containerId) return
    const owner = docker('inspect', '--format', `{{index .Config.Labels "${label}"}}`, containerId)
    assert.equal(owner, name, 'Refusing to remove a container that does not belong to this recipe')
    docker('rm', '--force', '--volumes', containerId)
  })
  containerId = docker(
    'create',
    '--pull=never',
    '--name',
    name,
    '--label',
    `${label}=${name}`,
    '--publish',
    '127.0.0.1::5672',
    '--publish',
    '127.0.0.1::15672',
    '--env',
    `RABBITMQ_DEFAULT_USER=${user}`,
    '--env',
    `RABBITMQ_DEFAULT_PASS=${password}`,
    image,
  )
  docker('start', containerId)

  const port = (target) => {
    const address = docker('port', name, `${target}/tcp`)
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    return address.split(':')[1]
  }
  const amqpPort = port(5672)
  const apiUrl = `http://127.0.0.1:${port(15672)}`
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
  async function request(path, method = 'GET', body) {
    const response = await fetch(`${apiUrl}${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(3_000),
    })
    assert.ok(
      response.ok,
      `RabbitMQ management API returned ${response.status} for ${method} ${path}`,
    )
    const bodyText = await response.text()
    return bodyText ? JSON.parse(bodyText) : undefined
  }

  let brokerVersion
  await waitFor(
    async () => {
      try {
        brokerVersion = (await request('/api/overview')).rabbitmq_version
        return Boolean(brokerVersion)
      } catch {
        return false
      }
    },
    'RabbitMQ management API did not become ready',
    60_000,
  )
  t.diagnostic(`RabbitMQ ${brokerVersion}`)

  const receive = (name) =>
    request(`${queue(name)}/get`, 'POST', {
      count: 2,
      ackmode: 'ack_requeue_false',
      encoding: 'auto',
    })
  async function publish(routingKey, message) {
    const result = await request(`${exchange}/publish`, 'POST', {
      routing_key: routingKey,
      properties: { delivery_mode: 2, content_type: 'application/json' },
      payload_encoding: 'string',
      payload: JSON.stringify(message),
    })
    assert.equal(result.routed, true)
  }
  const upload = (id) => publish('bal.uploaded', { id, payload: 'voie_nom;numero\nVoie fictive;0' })
  async function removeParsedBinding(name) {
    const bindings = await request(binding(name))
    const destination = bindings.find((item) => item.routing_key === parsedRoute)
    assert.ok(destination, name)
    await request(`${binding(name)}/${encodeURIComponent(destination.properties_key)}`, 'DELETE')
  }

  await request(exchange, 'PUT', { type: 'topic', durable: true })
  for (const name of downstream) await request(queue(name), 'PUT', { durable: true })
  await request(queue(legacyQueue), 'PUT', { durable: true })
  await request(binding(legacyQueue), 'POST', { routing_key: parsedRoute, arguments: {} })
  await publish(parsedRoute, { id: 'ancien-depot-fictif', rows: [] })
  assert.equal((await receive(legacyQueue)).length, 1)
  assert.deepEqual(await receive(legacyQueue), [])
  await removeParsedBinding(legacyQueue)

  let parserLog = ''
  parser = spawn(process.execPath, [fileURLToPath(parserEntry)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      NODE_ENV: 'production',
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: amqpPort,
      RABBITMQ_USER: user,
      RABBITMQ_PASSWORD: password,
    },
  })
  for (const stream of [parser.stdout, parser.stderr]) {
    stream.setEncoding('utf8').on('data', (text) => {
      parserLog = (parserLog + text).slice(-4096)
    })
  }
  await waitFor(() => parserLog.includes('En écoute'), 'BAL parser did not start listening', 15_000)

  async function verifyDelivery(id, timeoutMs) {
    await waitFor(
      async () => {
        const queues = await Promise.all(destinations.map((name) => request(queue(name))))
        return queues.every((state) => state.messages_ready >= 1)
      },
      'Expected a message in every enrichment queue',
      timeoutMs,
    )
    for (const name of destinations) {
      const messages = await receive(name)
      assert.equal(messages.length, 1, name)
      assert.equal(messages[0].routing_key, parsedRoute)
      assert.equal(messages[0].properties.delivery_mode, 2)
      assert.deepEqual(JSON.parse(messages[0].payload), {
        id,
        rows: [{ __balRowIndex: 0, voie_nom: 'Voie fictive', numero: '0' }],
      })
    }
    await waitFor(
      async () => {
        const state = await request(queue('ban.parser'))
        return state.messages === 0
      },
      'Expected the original BAL upload to be acknowledged',
      10_000,
    )
    for (const name of [...downstream, legacyQueue]) assert.deepEqual(await receive(name), [])
  }

  await upload('livraison-fictive')
  await verifyDelivery('livraison-fictive', 12_000)

  for (const name of destinations) {
    await removeParsedBinding(name)
  }
  const start = performance.now()
  await upload('reprise-fictive')
  await waitFor(
    () => parserLog.includes('Envoi aux enrichisseurs non confirmé'),
    'Expected the broker to return the unroutable publication',
    12_000,
  )
  await waitFor(
    async () => (await request(queue('ban.parser'))).messages_unacknowledged === 1,
    'Expected the original BAL upload to remain unacknowledged during the retry delay',
    12_000,
  )
  for (const name of destinations) {
    assert.deepEqual(await receive(name), [])
    await request(binding(name), 'POST', { routing_key: parsedRoute, arguments: {} })
  }
  await verifyDelivery('reprise-fictive', 42_000)
  assert.ok(performance.now() - start >= 29_000, 'Expected a delayed retry')
  await waitFor(
    async () => (await request(queue('ban.parser'))).message_stats?.redeliver >= 1,
    'RabbitMQ did not report a redelivery of the original upload',
    10_000,
  )
})
