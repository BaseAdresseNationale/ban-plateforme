import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const deploy = fileURLToPath(new URL('./deploy-prod.sh', import.meta.url))

function run(t, tag, ...args) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ban-plan-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const apps = [
    'ban-core-api',
    'ban-core-writer',
    'ban-district-admin',
    'beautifier',
    'target-key',
    'old-district/data',
  ]
  if (tag !== 'legacy-tree') apps.push('postal-code')
  for (const dir of [...apps.map((app) => `apps/${app}`), 'bin']) {
    mkdirSync(path.join(cwd, dir), { recursive: true })
  }
  if (tag !== 'no-gazetteer') {
    writeFileSync(path.join(cwd, 'apps/old-district/data/gazetteer.sqlite'), 'fixture')
  }
  writeFileSync(
    path.join(cwd, '.env.docker'),
    'PG_USER=test\nPG_PASSWORD=fictive\nPG_DB=fixture\nPG_HOST=postgres\nPG_PORT=5432\n' +
      'RABBITMQ_HOST=rabbitmq\nRABBITMQ_USER=test\nRABBITMQ_PASSWORD=fictive\nRABBITMQ_PORT=5672\nMONGO_PORT=27017\n',
  )
  const lock = path.join(cwd, 'ban-deploy-fixture.lock')
  if (tag === 'busy') mkdirSync(lock)
  const compose = path.join(cwd, 'docker-compose.prod.generated.yml')
  writeFileSync(compose, 'previous')
  writeFileSync(
    path.join(cwd, 'bin/docker'),
    `#!/bin/sh
echo "$*" >> calls
case "$*" in
  "compose "*"config --format yaml") echo "name: fixture" ;;
  "compose "*"ps --all --quiet rabbitmq")
    if [ "$SCENARIO" = changed ] && [ -f prepared ]; then echo replacement
    elif [ "$SCENARIO" != absent ]; then echo broker; fi ;;
  "inspect "*"broker"|"inspect "*"replacement")
    case "$SCENARIO" in
      legacy|down) echo "random fixture anonymous" ;;
      foreign) echo "rabbitmq other other_rabbitmq_data" ;;
      unknown) exit 1 ;;
      *) echo "rabbitmq fixture fixture_rabbitmq_data" ;;
    esac ;;
  "compose "*"config --quiet") test "$PORT" = 3000 || exit 1 ;;
  "compose "*"config --images") echo 'postgis/postgis:15-3.4'; echo 'app:test';;
  "image inspect app:test") test "$OFFLINE_TEST" = available ;;
  "image inspect postgis/postgis:15-3.4") test "$OFFLINE_TEST" != online ;;
  "run "*"old-district:corrupt "*) exit 1 ;;
  "run "*"--env POSTAL_CODE_ADMIN_TOKEN "*) test "$POSTAL_CODE_ADMIN_TOKEN" != invalid ;;
  "run "*"postal-code:http-only "*|"run "*"ban-district-admin:cli-only "*) exit 1 ;;
  "pull "*:missing|*"postal-code:old") exit 1 ;;
  "pull "*) touch prepared ;;
esac
`,
    { mode: 0o700 },
  )
  const result = spawnSync('bash', [deploy, tag, 'apply', ...args], {
    cwd,
    env: {
      PATH: `${cwd}/bin:/usr/bin:/bin`,
      TMPDIR: cwd,
      SCENARIO: tag,
      POSTAL_CODE_ADMIN_TOKEN:
        tag === 'bad-token'
          ? 'invalid'
          : args.includes('--with-postal') && tag !== 'no-token'
            ? 'x'.repeat(36)
            : undefined,
      OFFLINE_TEST: args.includes('--offline') ? tag : 'online',
    },
  })
  assert.equal(existsSync(lock), tag === 'busy')
  return {
    status: result.status,
    calls: readFileSync(path.join(cwd, 'calls'), 'utf8'),
    plan: readFileSync(compose, 'utf8'),
  }
}

test('a checkout without postal-code only asks for its own images', (t) => {
  const { status, calls, plan } = run(t, 'legacy-tree')
  assert.equal(status, 0)
  assert.match(plan, /ban-core-writer:legacy-tree/)
  assert.match(
    plan,
    /BAN_CORE_API_PORT: "\$\{PORT\}"\s+ports:\s+- "127\.0\.0\.1:\$\{PORT\}:\$\{PORT\}"/,
  )
  const ports = plan.match(/^ {6}- "[^"]+:[^"]+"$/gm)
  assert.equal(ports?.length, 7)
  for (const binding of ports) assert.match(binding, /"127\.0\.0\.1:/)
  assert.ok(plan.includes('image: postgis/postgis:15-3.4'))
  assert.ok(
    plan.includes('datcollversion IS NOT DISTINCT FROM pg_database_collation_actual_version'),
  )
  assert.ok(plan.includes('psql -X -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'))
  assert.ok(calls.includes('image inspect postgis/postgis:15-3.4'))
  assert.ok(calls.indexOf('pull postgis/postgis:15-3.4') >= 0)
  assert.ok(calls.indexOf('pull postgis/postgis:15-3.4') < calls.indexOf('down'))
  assert.doesNotMatch(plan + calls, /postal-code/)
  assert.match(calls, /pull .*writer:legacy-tree[\s\S]*down[\s\S]*up -d/)
})

test('the five enrichers start by default without a postal token or HTTP server', (t) => {
  const { status, calls, plan } = run(t, 'new')
  assert.equal(status, 0)
  for (const service of [
    'ban-district-admin',
    'postal-code-worker',
    'old-district',
    'beautifier',
    'target-key',
  ]) {
    const block = plan.split(`  ${service}:\n`)[1].split('    depends_on:')[0]
    assert.ok(block.includes('command: ["node", "dist/index.js"]'), service)
  }
  assert.match(plan, /postal-code-worker:[\s\S]*POSTAL_CODE_DOCKER_AMQP: "1"/)
  assert.equal(plan.match(/POSTAL_CODE_DOCKER_AMQP/g)?.length, 1)
  assert.match(
    plan,
    /source: .\/apps\/old-district\/data\/gazetteer.sqlite\s+target: \/app\/data\/gazetteer.sqlite\s+read_only: true/,
  )
  assert.doesNotMatch(plan, /POSTAL_CODE_ADMIN_TOKEN|dist\/server.js|^ {2}postal-code:/m)
  assert.match(calls, /pull .*postal-code:new/)
  assert.match(calls, /--network none --mount .*gazetteer.sqlite,readonly .*old-district:new/)
  assert.ok(calls.indexOf('createGazetteer') >= 0)
  assert.ok(calls.indexOf('createGazetteer') < calls.indexOf('down'))
  assert.doesNotMatch(calls, /POSTAL_CODE_ADMIN_TOKEN/)
  for (const file of ['dist/cli.js', 'dist/server.js']) {
    assert.ok(calls.includes(file))
    assert.ok(calls.indexOf(file) < calls.indexOf('down'))
  }
})

test('reuses durable RabbitMQ storage and refuses unsafe replacement or shutdown', (t) => {
  for (const tag of ['absent', 'existing']) {
    const { status, plan, calls } = run(t, tag)
    assert.equal(status, 0)
    assert.match(plan, /hostname: rabbitmq\s+stop_grace_period: 60s/)
    assert.match(plan, /rabbitmq_data:\/var\/lib\/rabbitmq/)
    assert.match(plan, /^volumes:\n {2}rabbitmq_data:/m)
    assert.equal(calls.match(/ps --all --quiet rabbitmq/g)?.length, 2)
    assert.match(calls, /down --remove-orphans\n/)
  }
  for (const tag of ['legacy', 'foreign', 'unknown', 'busy', 'changed', 'down']) {
    const { status, plan, calls } = run(t, tag)
    assert.notEqual(status, 0, tag)
    assert.equal(plan, 'previous')
    assert.doesNotMatch(calls, /down --remove-orphans|up -d/)
    if (tag === 'changed') assert.match(calls, /pull [\s\S]*inspect .*replacement/)
    else assert.doesNotMatch(calls, /pull /)
  }
})

test('incompatible entry points or missing inputs leave the running stack intact', (t) => {
  for (const tag of ['old', 'http-only', 'cli-only', 'no-gazetteer', 'no-token']) {
    const { status, calls, plan } = run(t, tag, ...(tag === 'no-token' ? ['--with-postal'] : []))
    assert.notEqual(status, 0, tag)
    assert.equal(plan, 'previous')
    assert.doesNotMatch(calls, /down|up -d/)
  }
})

test('an unreadable index or invalid token in the actual image blocks the switch', (t) => {
  for (const tag of ['corrupt', 'bad-token']) {
    const { status, plan, calls } = run(t, tag, '--with-postal')
    assert.notEqual(status, 0)
    assert.equal(plan, 'previous')
    assert.doesNotMatch(calls, /down|up -d/)
  }
})

test('explicit postal deployment supplies its token only at runtime', (t) => {
  const { status, plan, calls } = run(t, 'new', '--with-postal')
  assert.match(
    calls,
    /--network none --env POSTAL_CODE_ADMIN_TOKEN --entrypoint node .*postal-code:new/,
  )
  assert.ok(calls.indexOf('parsePostalTokens') >= 0)
  assert.ok(calls.indexOf('parsePostalTokens') < calls.indexOf('down'))
  assert.doesNotMatch(calls, /x{36}/)
  assert.equal(status, 0)
  assert.match(plan, /postal-code:new/)
  assert.match(plan, /postal-code-worker:[\s\S]*dist\/index.js/)
  assert.match(
    plan,
    / {2}postal-code:\s+image: [^\n]+postal-code:new\s+container_name: postal-code\s+command: \["node", "dist\/server.js"\]/,
  )
  assert.equal(plan.match(/postal-code:new/g)?.length, 2)
  assert.ok(plan.includes('POSTAL_CODE_HOST=0.0.0.0'))
  assert.ok(plan.includes('POSTAL_CODE_PORT=3000'))
  assert.doesNotMatch(plan.split('  postal-code:')[1].split('    depends_on:')[0], /ports:/)
  assert.equal(plan.match(/POSTAL_CODE_ADMIN_TOKEN/g)?.length, 1)
  assert.doesNotMatch(plan, /x{36}/)
})

test('explicit offline rollback checks every local image and never pulls', (t) => {
  const { status, calls } = run(t, 'available', '--offline')
  assert.equal(status, 0)
  assert.match(calls, /image inspect postgis.*\nimage inspect app:test/)
  assert.doesNotMatch(calls, /^pull /m)
  assert.match(calls, /up -d --pull never/)
  for (const tag of ['missing', 'latest']) {
    const rejected = run(t, tag, '--offline')
    assert.notEqual(rejected.status, 0)
    assert.equal(rejected.plan, 'previous')
    assert.doesNotMatch(rejected.calls, /down|up -d|^pull /m)
  }
})

test('a missing image leaves the previous stack and its compose file intact', (t) => {
  for (const tag of ['old', 'missing']) {
    const { status, calls, plan } = run(t, tag, '--with-postal')
    assert.notEqual(status, 0)
    assert.match(calls, /pull /)
    assert.doesNotMatch(calls, /down|up -d/)
    assert.equal(plan, 'previous')
  }
})
