import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const deploy = fileURLToPath(new URL('./deploy-dev.sh', import.meta.url))

test('the local plan includes all five consumers and checks the Gazetteer before stopping', (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ban-local-enrichers-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const services = [
    'ban-core-api',
    'beautifier',
    'target-key',
    'postal-code',
    'old-district',
    'ban-district-admin',
  ]
  for (const service of services) {
    const dir = path.join(cwd, 'apps', service)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'package.json'), '{}', { flag: 'wx' })
  }
  writeFileSync(path.join(cwd, 'docker'), '#!/bin/sh\ntest "$*" = info || exit 1\n', {
    mode: 0o700,
  })
  writeFileSync(path.join(cwd, 'pnpm'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  writeFileSync(
    path.join(cwd, '.env.docker'),
    'PG_USER=test\nPG_PASSWORD=fictive\nPG_DB=fixture\nPG_HOST=postgres\nPG_PORT=5432\n' +
      'RABBITMQ_HOST=rabbitmq\nRABBITMQ_USER=test\nRABBITMQ_PASSWORD=fictive\nRABBITMQ_PORT=5672\nMONGO_HOST=mongo\nMONGO_PORT=27017\n',
  )
  const run = (command) =>
    spawnSync('bash', [deploy, command], {
      cwd,
      env: { PATH: `${cwd}:/usr/bin:/bin`, TMPDIR: cwd },
      encoding: 'utf8',
    })
  const plan = run('plan')
  assert.equal(plan.status, 0, plan.stderr)
  assert.doesNotMatch(plan.stdout, /fictive/)
  assert.match(plan.stdout, /hostname: rabbitmq\s+stop_grace_period: 60s/)
  assert.match(plan.stdout, /rabbitmq_data:\/var\/lib\/rabbitmq/)
  assert.match(plan.stdout, /^volumes:\n {2}rabbitmq_data:/m)
  const ports = plan.stdout.match(/^ {6}- "[^"]+:[^"]+"$/gm)
  assert.equal(ports?.length, 7)
  for (const binding of ports) assert.match(binding, /"127\.0\.0\.1:/)
  assert.match(plan.stdout, /image: postgis\/postgis:15-3.4/)
  assert.match(
    plan.stdout,
    /BAN_CORE_API_PORT: "\$\{PORT\}"\s+ports:\s+- "127\.0\.0\.1:\$\{PORT\}:\$\{PORT\}"/,
  )
  for (const service of services) {
    const block = plan.stdout.split(`  ${service}:\n`)[1].split('    depends_on:')[0]
    assert.ok(block.includes('command: ["node", "dist/index.js"]'), service)
    assert.equal(block.includes('POSTAL_CODE_DOCKER_AMQP: "1"'), service === 'postal-code')
    assert.equal(block.includes('target: /app/data/gazetteer.sqlite'), service === 'old-district')
  }
  const rejected = run('apply')
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /Gazetteer manquant/)
  assert.doesNotMatch(rejected.stdout, /Arret des services/)

  const compose = path.join(cwd, 'docker-compose.local.generated.yml')
  writeFileSync(compose, 'previous')
  mkdirSync(path.join(cwd, 'apps/old-district/data'))
  writeFileSync(path.join(cwd, 'apps/old-district/data/gazetteer.sqlite'), 'fixture')
  writeFileSync(
    path.join(cwd, 'pnpm'),
    `#!/bin/sh
echo "$*" >> calls
if [ "$1" = deploy ]; then mkdir deploy; fi
`,
  )
  writeFileSync(
    path.join(cwd, 'docker'),
    `#!/bin/sh
echo "$*" >> calls
if [ "$1" = compose ]; then
  test "$PORT" = 3000 || exit 1
  case "$*" in
    *"config --format yaml") echo 'name: fixture' ;;
    *"ps --all --quiet rabbitmq") if [ -f old ]; then echo legacy; fi ;;
  esac
fi
if [ "$1" = inspect ]; then echo 'random fixture anonymous'; fi
if [ "$1" = run ]; then exit 1; fi
`,
  )
  const corrupt = run('apply')
  assert.notEqual(corrupt.status, 0)
  assert.match(corrupt.stderr, /index Gazetteer/)
  assert.equal(readFileSync(compose, 'utf8'), 'previous')
  const calls = readFileSync(path.join(cwd, 'calls'), 'utf8')
  assert.match(
    calls,
    /config --quiet[\s\S]*db:generate[\s\S]*build[\s\S]*ban-local\/old-district:local/,
  )
  assert.doesNotMatch(calls, /down|up -d/)

  writeFileSync(path.join(cwd, 'old'), '')
  for (const command of ['apply', 'down']) {
    const unsafe = run(command)
    assert.notEqual(unsafe.status, 0)
    assert.match(unsafe.stderr, /Stockage RabbitMQ incompatible/)
    assert.doesNotMatch(
      readFileSync(path.join(cwd, 'calls'), 'utf8'),
      /down --remove-orphans|up -d/,
    )
  }
  appendFileSync(path.join(cwd, '.env.docker'), 'export POSTAL_CODE_ADMIN_TOKEN=private-test\n')
  const shared = run('plan')
  assert.notEqual(shared.status, 0)
  assert.match(shared.stderr, /hors du fichier partagé/)
  assert.doesNotMatch(shared.stderr + shared.stdout, /private-test/)
})
