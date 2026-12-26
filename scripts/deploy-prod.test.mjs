import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const deploy = fileURLToPath(new URL('./deploy-prod.sh', import.meta.url))

function run(t, tag, ...args) {
  return simulate(t, { tag, args })
}

const internal = 'i'.repeat(36)
const client = 'c'.repeat(36)

function simulate(
  t,
  {
    tag = 'new',
    args = ['--with-report'],
    command = 'apply',
    dev = false,
    env = {},
    extra = '',
    locked = false,
    previous = true,
  } = {},
) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ban-plan-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const lock = path.join(cwd, 'ban-deploy-fixture.lock')
  if (locked) mkdirSync(lock)
  for (const dir of [
    'apps/ban-core-api',
    'apps/ban-core-writer',
    'apps/postal-code',
    'apps/ban-report',
    'apps/merger',
    'bin',
  ]) {
    mkdirSync(path.join(cwd, dir), { recursive: true })
    if (dir.startsWith('apps/')) writeFileSync(path.join(cwd, dir, 'package.json'), '{}')
  }
  writeFileSync(
    path.join(cwd, '.env.docker'),
    'PG_USER=test\nPG_PASSWORD=fictive\nPG_DB=fixture\nPG_HOST=postgres\nPG_PORT=5432\n' +
      'RABBITMQ_HOST=rabbitmq\nRABBITMQ_USER=test\nRABBITMQ_PASSWORD=fictive\nRABBITMQ_PORT=5672\nMONGO_HOST=mongo\nMONGO_PORT=27017\n' +
      'PG_URL=postgres://api:fictive@postgres:5432/fixture?schema=ban\n' +
      extra,
  )
  const compose = path.join(
    cwd,
    dev ? 'docker-compose.local.generated.yml' : 'docker-compose.prod.generated.yml',
  )
  writeFileSync(
    path.join(cwd, 'bin/pnpm'),
    '#!/bin/sh\nif [ "$1" = deploy ]; then mkdir deploy; fi\n',
    { mode: 0o700 },
  )
  writeFileSync(path.join(cwd, 'empty.json'), '[]')
  if (previous) writeFileSync(compose, 'previous')
  writeFileSync(
    path.join(cwd, 'bin/docker'),
    `#!/bin/sh
echo "$*" >> calls
case "$*" in
  "compose "*"config --format yaml")
    if [ -f prepared ] && [ -n "$PROJECT_CHANGE" ]; then echo "name: other"
    else echo "name: fixture"; fi ;;
  "compose "*"ps --all --quiet rabbitmq")
    if [ -f prepared ] && [ -n "$BROKER_CHANGE" ]; then
      if [ "$BROKER_CHANGE" != gone ]; then echo replacement; fi
    elif [ -n "$BROKER_FIXTURE" ]; then echo broker-fixture; fi ;;
  "inspect "*"replacement") echo "$BROKER_CHANGE" ;;
  "pull "*:missing|*"postal-code:old"|*"ban-report:old") exit 1 ;;
  "pull "*|"build "*) touch prepared ;;
  "inspect "*"broker-fixture") test "$BROKER_FIXTURE" != error || exit 1; echo "$BROKER_FIXTURE" ;;
  "compose "*"config --quiet") test "$PORT" = 3000 || exit 1 ;;
  "compose "*"config --images") echo 'postgis/postgis:15-3.4'; echo 'app:test';;
  "image inspect app:test") touch prepared; test "$OFFLINE_TEST" = available ;;
  "image inspect postgis/postgis:15-3.4") test "$OFFLINE_TEST" != online ;;
esac
`,
    { mode: 0o700 },
  )
  const launcher = dev ? [deploy.replace('deploy-prod.sh', 'deploy-dev.sh')] : [deploy, tag]
  const result = spawnSync('bash', [...launcher, command, ...args], {
    encoding: 'utf8',
    cwd,
    env: {
      PATH: `${cwd}/bin:/usr/bin:/bin`,
      TMPDIR: cwd,
      BAN_REPORT_PG_URL: 'postgresql://report:private_http@postgres:5432/fixture',
      BAN_REPORT_WORKER_PG_URL: 'postgresql://worker:private_worker@postgres:5432/fixture',
      BAN_REPORT_RABBITMQ_USER: 'report_consumer',
      BAN_REPORT_RABBITMQ_PASSWORD: 'private_consumer',
      POSTAL_CODE_ADMIN_TOKEN: 'x'.repeat(36),
      BAN_REPORT_INTERNAL_TOKEN: internal,
      BAN_API_AUTHORIZED_TOKENS: client,
      BAN_REPORT_ACCOUNTS_FILE: path.join(cwd, 'empty.json'),
      BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE: path.join(cwd, 'empty.json'),
      ...env,
      OFFLINE_TEST: args.includes('--offline') ? tag : 'online',
    },
  })
  assert.equal(existsSync(lock), locked, 'Release only the lock acquired by this invocation')
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    calls: readFileSync(path.join(cwd, 'calls'), 'utf8'),
    plan: existsSync(compose) ? readFileSync(compose, 'utf8') : undefined,
  }
}

test('rollback to a tag without the optional postal API only asks for its own images', (t) => {
  const { status, calls, plan } = run(t, 'old')
  assert.equal(status, 0)
  assert.match(plan, /ban-core-writer:old/)
  assert.match(plan, /BAN_CORE_API_PORT: "\$\{PORT\}"\s+ports:\s+- "\$\{PORT\}:\$\{PORT\}"/)
  assert.ok(plan.includes('image: postgis/postgis:15-3.4'))
  assert.ok(
    plan.includes('datcollversion IS NOT DISTINCT FROM pg_database_collation_actual_version'),
  )
  assert.ok(plan.includes('psql -X -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'))
  assert.ok(calls.includes('image inspect postgis/postgis:15-3.4'))
  assert.ok(calls.indexOf('pull postgis/postgis:15-3.4') >= 0)
  assert.ok(calls.indexOf('pull postgis/postgis:15-3.4') < calls.indexOf('down'))
  assert.doesNotMatch(plan + calls, /postal-code/)
  assert.doesNotMatch(plan + calls, /ban-report|BAN_REPORT/)
  assert.match(calls, /pull .*writer:old[\s\S]*down[\s\S]*up -d/)
})

test('explicit postal deployment supplies its token only at runtime', (t) => {
  const { status, plan } = run(t, 'new', '--with-postal')
  assert.equal(status, 0)
  assert.match(plan, /postal-code:new/)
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

function section(plan, service) {
  const block = plan.split(`  ${service}:\n`)[1]
  assert.ok(block, service)
  return block.split(/\n {2}[a-z]/)[0]
}

function assertReport(plan) {
  const api = section(plan, 'ban-core-api')
  const http = section(plan, 'ban-report')
  const worker = section(plan, 'ban-report-worker')
  const merger = section(plan, 'merger')
  assert.match(worker, /stop_grace_period: 60s/)
  assert.match(merger, /BAN_REPORT_ENABLED=1/)
  assert.match(merger, /BAN_REPORT_NAMESPACE/)
  assert.match(merger, /BAN_REPORT_EXCHANGE/)
  assert.doesNotMatch(merger, /BAN_REPORT_INTERNAL_TOKEN|BAN_API_AUTHORIZED_TOKENS|BAN_REPORT_URL/)
  assert.match(api, /BAN_REPORT_URL: http:\/\/ban-report:3000/)
  assert.match(api, /PG_URL: \$\{PG_URL\}/)
  assert.match(api, /BAN_API_AUTHORIZED_TOKENS/)
  assert.match(api, /BAN_REPORT_ACCOUNTS_FILE: \/run\/ban\/accounts.json/)
  assert.doesNotMatch(http, /mongo:|rabbitmq:/)
  assert.match(http, /BAN_REPORT_HOST=0\.0\.0\.0/)
  assert.match(http, /BAN_REPORT_PORT=3000/)
  assert.match(http, /BAN_REPORT_INTERNAL_TOKEN/)
  assert.match(http, /BAN_REPORT_LOOKUP_MONGO_URI/)
  assert.match(http, /"node", "dist\/index\.js"/)
  assert.match(worker, /"node", "dist\/worker\.js"/)
  assert.match(worker, /RABBITMQ_HOST=rabbitmq/)
  assert.match(worker, /RABBITMQ_PORT=5672/)
  assert.match(http, /- PG_URL=\$\{BAN_REPORT_PG_URL\}/)
  assert.match(worker, /- PG_URL=\$\{BAN_REPORT_WORKER_PG_URL\}/)
  assert.match(worker, /- RABBITMQ_USER=\$\{BAN_REPORT_RABBITMQ_USER\}/)
  assert.match(worker, /- RABBITMQ_PASSWORD=\$\{BAN_REPORT_RABBITMQ_PASSWORD\}/)
  assert.doesNotMatch(http, /WORKER_PG_URL|RABBITMQ_/)
  assert.doesNotMatch(api + merger, /BAN_REPORT_(WORKER_PG_URL|PG_URL|RABBITMQ_)/)
  assert.doesNotMatch(worker, /- (PG_URL|RABBITMQ_USER|RABBITMQ_PASSWORD)\s*$/m)
  assert.doesNotMatch(plan, /private_http|private_worker|private_consumer|report_consumer/)
  assert.doesNotMatch(worker, /BAN_REPORT_INTERNAL_TOKEN|LOOKUP_MONGO|API_DEPOT_URL/)
  assert.doesNotMatch(http + worker, /ports:|env_file:|BAN_API_AUTHORIZED_TOKENS|accounts.json/)
  assert.equal(http.match(/image: (.*)/)[1], worker.match(/image: (.*)/)[1])
  for (const role of [http, worker]) {
    assert.match(role, /source: \$\{BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE\}/)
    assert.match(role, /read_only: true/)
    assert.match(role, /create_host_path: false/)
  }
  assert.doesNotMatch(section(plan, 'ban-core-writer'), /BAN_REPORT|BAN_API_AUTHORIZED_TOKENS/)
  assert.ok(!plan.includes(internal) && !plan.includes(client))
}

test('both Docker launchers plan the two private processes without printing credentials', (t) => {
  for (const dev of [true, false]) {
    const { status, output, calls } = simulate(t, { dev, command: 'plan' })
    assert.equal(status, 0, output)
    assertReport(output)
    assert.doesNotMatch(output, /fictive/)
    assert.doesNotMatch(calls, /down|up -d|pull|build/)
    const disabled = simulate(t, { dev, command: 'plan', args: [] })
    assert.equal(disabled.status, 0)
    assert.doesNotMatch(disabled.output, /ban-report|BAN_REPORT/)
  }
})

test('the development build validates Compose before replacing the previous stack', (t) => {
  const { status, plan, calls, output } = simulate(t, { dev: true })
  assert.equal(status, 0, output)
  assertReport(plan)
  assert.match(
    calls,
    /config --quiet[\s\S]+build -t ban-local\/ban-report:local[\s\S]+down[\s\S]+up -d/,
  )
  assert.doesNotMatch(output, /fictive/)
})

test('one tagged report image serves both entry points alongside the optional postal API', (t) => {
  const { status, plan, calls, output } = simulate(t, {
    args: ['--with-report', '--with-postal'],
    env: {
      BAN_REPORT_LOOKUP_MONGO_URI: 'mongodb://mongo:27017',
      BAN_REPORT_LOOKUP_MONGO_DB: 'fixture',
      API_DEPOT_URL: 'https://depot.example.test',
    },
  })
  assert.equal(status, 0, output)
  assertReport(plan)
  assert.match(plan, /postal-code:new/)
  assert.equal(calls.match(/pull .*ban-report:new/g)?.length, 1)
  assert.doesNotMatch(calls, /pull .*ban-report-worker/)
  assert.match(calls, /config --quiet[\s\S]+pull .*ban-report:new[\s\S]+down[\s\S]+up -d/)
  const offline = simulate(t, { tag: 'available', args: ['--offline', '--with-report'] })
  assert.equal(offline.status, 0, offline.output)
  assertReport(offline.plan)
  assert.match(offline.calls, /up -d --pull never/)
})

test('unsafe or incomplete report configuration leaves the previous deployment intact', (t) => {
  for (const options of [
    { tag: 'old' },
    { env: { BAN_REPORT_INTERNAL_TOKEN: undefined } },
    { env: { BAN_REPORT_INTERNAL_TOKEN: internal, DISTRICT_ADMIN_INTERNAL_TOKEN: internal } },
    { env: { BAN_API_AUTHORIZED_TOKENS: '' } },
    { env: { BAN_API_AUTHORIZED_TOKENS: `${client},${internal}` } },
    { env: { BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE: 'missing.json' } },
    { env: { BAN_REPORT_LOOKUP_MONGO_DB: 'fixture' } },
    { env: { BAN_REPORT_ACCOUNTS_FILE: 'relative.json' } },
    { extra: `BAN_REPORT_INTERNAL_TOKEN=${internal}\n` },
    { extra: `BAN_API_AUTHORIZED_TOKENS=${client}\n` },
    { extra: 'BAN_REPORT_URL=http://ignored.invalid\n' },
    { extra: 'PG_URL=\n' },
    { env: { BAN_REPORT_INTERNAL_TOKEN: 'short' }, dev: true },
  ]) {
    const { status, plan, output, calls } = simulate(t, options)
    assert.notEqual(status, 0)
    assert.equal(plan, 'previous')
    assert.doesNotMatch(calls, /down|up -d/)
    assert.ok(!output.includes(internal) && !output.includes(client))
  }
})

test('report selection defaults to off and accepts a shell override or an explicit switch', (t) => {
  for (const dev of [true, false]) {
    const plan = (extra, env = {}, args = []) =>
      simulate(t, { dev, command: 'plan', extra, env, args })
    const off = 'BAN_REPORT_ENABLED=0\n'
    const on = 'BAN_REPORT_ENABLED=1\n'
    const overridden = plan(on, { BAN_REPORT_ENABLED: '0' })
    assert.match(section(overridden.output, 'ban-core-api'), /BAN_REPORT_ENABLED: "0"/)
    assert.match(section(overridden.output, 'merger'), /BAN_REPORT_ENABLED=0/)
    for (const result of [plan(''), plan(off), overridden]) {
      assert.equal(result.status, 0, result.output)
      assert.doesNotMatch(result.output, /ban-report|BAN_REPORT_URL/)
    }
    for (const result of [
      plan(on),
      plan(off, { BAN_REPORT_ENABLED: '1' }),
      plan(off, {}, ['--with-report']),
    ]) {
      assert.equal(result.status, 0, result.output)
      assertReport(result.output)
      assert.match(section(result.output, 'ban-core-api'), /BAN_REPORT_ENABLED: "1"/)
      for (const role of ['ban-report', 'ban-report-worker'])
        assert.match(section(result.output, role), /BAN_REPORT_ENABLED=1/)
    }
    const noSecrets = {
      BAN_REPORT_PG_URL: undefined,
      BAN_REPORT_WORKER_PG_URL: undefined,
      BAN_REPORT_RABBITMQ_USER: undefined,
      BAN_REPORT_RABBITMQ_PASSWORD: undefined,
      BAN_REPORT_INTERNAL_TOKEN: undefined,
      BAN_API_AUTHORIZED_TOKENS: undefined,
      BAN_REPORT_ACCOUNTS_FILE: undefined,
      BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE: undefined,
    }
    const preview = simulate(t, { dev, command: 'plan', env: noSecrets })
    assert.equal(preview.status, 0)
    const disabled = simulate(t, { dev, extra: off, args: [], env: noSecrets })
    assert.equal(disabled.status, 0, disabled.output)
    assert.doesNotMatch(disabled.plan, /ban-report|BAN_REPORT_URL/)
    for (const result of [
      simulate(t, { dev, extra: on, args: [], env: noSecrets }),
      simulate(t, { dev, extra: 'BAN_REPORT_ENABLED=2\n', args: [] }),
      simulate(t, { dev, env: { BAN_REPORT_ENABLED: 'true' } }),
      simulate(t, { dev, env: { BAN_REPORT_ENABLED: '' }, args: [] }),
    ]) {
      assert.notEqual(result.status, 0)
      assert.equal(result.plan, 'previous')
      assert.doesNotMatch(result.calls, /down|up -d|pull|build/)
    }
  }
})

test('the broker keeps its identity and storage across changes in activation', (t) => {
  for (const dev of [true, false]) {
    for (const enabled of ['0', '1']) {
      const result = simulate(t, {
        dev,
        args: [],
        env: {
          BAN_REPORT_ENABLED: enabled,
          BROKER_FIXTURE: 'rabbitmq fixture fixture_rabbitmq_data',
        },
      })
      assert.equal(result.status, 0, result.output)
      const block = section(result.plan, 'rabbitmq')
      assert.match(block, /hostname: rabbitmq/)
      assert.match(block, /rabbitmq_data:\/var\/lib\/rabbitmq/)
      assert.match(result.plan, /^volumes:\n {2}rabbitmq_data:/m)
      assert.doesNotMatch(result.calls, /down .*--volumes|down .*-v\b|volume rm/)
      assert.match(result.calls, /inspect .*broker-fixture[\s\S]+down/)
    }
    const down = simulate(t, {
      dev,
      command: 'down',
      args: [],
      env: { BROKER_FIXTURE: 'old fixture anonymous' },
    })
    assert.notEqual(down.status, 0)
    assert.match(down.output, /Stockage RabbitMQ incompatible/)
    assert.doesNotMatch(down.calls, /down --remove-orphans/)
    for (const value of [
      'random fixture anonymous',
      'old fixture fixture_rabbitmq_data',
      'rabbitmq fixture other_rabbitmq_data',
      'error',
    ]) {
      const refused = simulate(t, { dev, env: { BROKER_FIXTURE: value } })
      assert.notEqual(refused.status, 0)
      assert.equal(refused.plan, 'previous')
      assert.doesNotMatch(refused.calls, /down|up -d/)
    }
  }
})

test('report credentials are required, separate and absent from the shared file', (t) => {
  for (const env of [
    { BAN_REPORT_PG_URL: undefined },
    { BAN_REPORT_WORKER_PG_URL: '' },
    { BAN_REPORT_WORKER_PG_URL: 'postgres://api:other@postgres:5432/fixture' },
    { BAN_REPORT_WORKER_PG_URL: 'postgres://report:other@postgres:5432/fixture' },
    { BAN_REPORT_WORKER_PG_URL: 'postgres://test:other@postgres:5432/fixture' },
    { BAN_REPORT_WORKER_PG_URL: 'postgres://worker:other@postgres:5432/fixture?user=api' },
    { BAN_REPORT_PG_URL: 'postgres://server:other@postgres:5432/another' },
    { BAN_REPORT_RABBITMQ_USER: undefined },
    { BAN_REPORT_RABBITMQ_USER: 'test' },
    { BAN_REPORT_RABBITMQ_PASSWORD: 'fictive' },
    { BAN_REPORT_RABBITMQ_PASSWORD: '' },
  ]) {
    const result = simulate(t, { env })
    assert.notEqual(result.status, 0)
    assert.equal(result.plan, 'previous')
    assert.doesNotMatch(result.output, /private_|report_consumer|fictive|postgres(ql)?:\/\//)
    assert.doesNotMatch(result.calls, /down|up -d|pull|build/)
  }
  for (const name of [
    'BAN_REPORT_PG_URL',
    'BAN_REPORT_WORKER_PG_URL',
    'BAN_REPORT_RABBITMQ_USER',
    'BAN_REPORT_RABBITMQ_PASSWORD',
  ]) {
    const result = simulate(t, { dev: true, command: 'plan', extra: `${name}=shared\n` })
    assert.notEqual(result.status, 0)
    assert.doesNotMatch(result.output, /shared/)
  }
})

test('apply rechecks the inspected broker or its absence after image preparation', (t) => {
  const valid = 'rabbitmq fixture fixture_rabbitmq_data'
  const offline = simulate(t, {
    tag: 'available',
    args: ['--offline'],
    env: { BROKER_CHANGE: valid },
  })
  assert.notEqual(offline.status, 0)
  assert.equal(offline.plan, 'previous')
  assert.match(offline.calls, /image inspect app:test/)
  assert.doesNotMatch(offline.calls, /down|up -d/)
  for (const dev of [true, false]) {
    for (const [before, after] of [
      [undefined, 'legacy fixture anonymous'],
      [undefined, valid],
      [valid, valid],
      [valid, 'gone'],
    ]) {
      const result = simulate(t, { dev, env: { BROKER_FIXTURE: before, BROKER_CHANGE: after } })
      assert.notEqual(result.status, 0)
      assert.equal(result.plan, 'previous')
      assert.match(result.calls, /pull |build -t /)
      assert.doesNotMatch(result.calls, /down|up -d/)
    }
    const first = simulate(t, { dev, previous: false, env: { BROKER_CHANGE: valid } })
    assert.notEqual(first.status, 0)
    assert.equal(first.plan, undefined)
    assert.doesNotMatch(first.calls, /down|up -d/)
    const changed = simulate(t, { dev, env: { PROJECT_CHANGE: 'yes' } })
    assert.notEqual(changed.status, 0)
    assert.equal(changed.plan, 'previous')
    assert.doesNotMatch(changed.calls, /down|up -d/)
    const foreign = simulate(t, {
      dev,
      env: { BROKER_FIXTURE: 'rabbitmq other other_rabbitmq_data' },
    })
    assert.notEqual(foreign.status, 0)
    assert.doesNotMatch(foreign.calls, /down|up -d/)
    for (const command of ['apply', 'down']) {
      const busy = simulate(t, { dev, command, locked: true, args: [] })
      assert.notEqual(busy.status, 0)
      assert.equal(busy.plan, 'previous')
      assert.doesNotMatch(busy.calls, /down|up -d|pull|build/)
    }
  }
})
