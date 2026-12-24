import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const deploy = fileURLToPath(new URL('./deploy-prod.sh', import.meta.url))

function run(t, tag, ...args) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'ban-plan-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  for (const dir of ['apps/ban-core-api', 'apps/ban-core-writer', 'apps/postal-code', 'bin']) {
    mkdirSync(path.join(cwd, dir), { recursive: true })
  }
  writeFileSync(
    path.join(cwd, '.env.docker'),
    'PG_USER=test\nPG_PASSWORD=fictive\nPG_DB=fixture\nPG_HOST=postgres\nPG_PORT=5432\n' +
      'RABBITMQ_HOST=rabbitmq\nRABBITMQ_USER=test\nRABBITMQ_PASSWORD=fictive\nRABBITMQ_PORT=5672\nMONGO_PORT=27017\n',
  )
  const compose = path.join(cwd, 'docker-compose.prod.generated.yml')
  writeFileSync(compose, 'previous')
  writeFileSync(
    path.join(cwd, 'bin/docker'),
    `#!/bin/sh
echo "$*" >> calls
case "$*" in
  "compose "*"config --quiet") test "$PORT" = 3000 || exit 1 ;;
  "compose "*"config --images") echo 'postgis/postgis:15-3.4'; echo 'app:test';;
  "image inspect app:test") test "$OFFLINE_TEST" = available ;;
  "image inspect postgis/postgis:15-3.4") test "$OFFLINE_TEST" != online ;;
  "pull "*:missing|*"postal-code:old") exit 1 ;;
esac
`,
    { mode: 0o700 },
  )
  const result = spawnSync('bash', [deploy, tag, 'apply', ...args], {
    cwd,
    env: {
      PATH: `${cwd}/bin:/usr/bin:/bin`,
      POSTAL_CODE_ADMIN_TOKEN: 'x'.repeat(36),
      OFFLINE_TEST: args.includes('--offline') ? tag : 'online',
    },
  })
  return {
    status: result.status,
    calls: readFileSync(path.join(cwd, 'calls'), 'utf8'),
    plan: readFileSync(compose, 'utf8'),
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
