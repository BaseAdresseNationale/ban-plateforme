import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const configuration = {
  PG_CONTAINER_NAME: 'fixture_postgres',
  PG_HOST: '127.0.0.1',
  PG_PORT: '15432',
  PG_DB: 'fixture_db',
  PG_USER: 'fixture_user',
  PG_PASSWORD: 'fixture-password',
  PG_URI: 'postgres://fixture_user:fixture-password@127.0.0.1:15432/fixture_db',
  PG_URL: 'postgres://fixture_user:fixture-password@127.0.0.1:15432/fixture_db?schema=ban',
}

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ban-db-init-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'scripts'))
  const bin = path.join(root, 'bin')
  await mkdir(bin)
  for (const name of ['dev-db-init.sh', 'load-env.mjs'])
    await copyFile(new URL(`./${name}`, import.meta.url), path.join(root, 'scripts', name))
  await writeFile(path.join(root, 'ban_schema.sql'), '-- Fixture sans donnees\n')
  await writeFile(path.join(root, 'package.json'), '{"scripts":{"db:bootstrap":"fixture"}}\n')
  await writeFile(
    path.join(root, '.env'),
    `${Object.entries(configuration)
      .map(([name, value]) => `${name}=${value}`)
      .join('\n')}\nenv_exports=dotenv-kept\n`,
  )
  const log = path.join(root, 'commands.log')
  await writeFile(log, '')
  await writeFile(
    path.join(bin, 'docker'),
    `#!/bin/sh
printf '%s\n' "docker $*" >> "$TEST_LOG"
case "$1" in
  ps) printf 'fixture_postgres\n' ;;
  exec)
    case "$*" in
      *to_regclass*) printf '%s\n' "$TEST_SCHEMA_EXISTS" ;;
      *) cat > /dev/null ;;
    esac ;;
esac
`,
    { mode: 0o755 },
  )
  await writeFile(
    path.join(bin, 'pnpm'),
    '#!/bin/sh\nprintf "pnpm %s %s\\n" "$*" "$env_exports" >> "$TEST_LOG"\n',
    { mode: 0o755 },
  )
  const run = (extra = {}) =>
    spawnSync('bash', ['scripts/dev-db-init.sh'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        TEST_LOG: log,
        TEST_SCHEMA_EXISTS: 't',
        ...extra,
      },
    })
  return { root, log, run }
}

test('initialization refuses PostgreSQL conflicts before Docker and never prints values', async (t) => {
  const { log, run } = await fixture(t)
  for (const name of Object.keys(configuration)) {
    for (const value of ['external-conflicting-value', '']) {
      const result = run({ [name]: value })
      assert.ifError(result.error)
      assert.equal(result.status, 1, result.stdout)
      assert.match(result.stderr, new RegExp(name))
      assert.doesNotMatch(
        result.stderr,
        /external-conflicting-value|fixture-password|postgres:\/\//,
      )
      assert.equal(await readFile(log, 'utf8'), '')
    }
  }
})

test('initialization accepts equal settings and preserves dotenv or shell env_exports', async (t) => {
  const { log, run } = await fixture(t)
  for (const extra of [{}, { ...configuration, env_exports: 'shell-kept' }]) {
    await writeFile(log, '')
    const result = run(extra)
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    const commands = await readFile(log, 'utf8')
    assert.match(commands, /docker exec -i fixture_postgres psql -U fixture_user -d fixture_db/)
    assert.match(
      commands,
      new RegExp(`pnpm --silent run db:bootstrap ${extra.env_exports ?? 'dotenv-kept'}`),
    )
  }
})

test('initialization imports only the configured fixture target and stops on dotenv failure', async (t) => {
  const { root, log, run } = await fixture(t)
  const imported = run({ TEST_SCHEMA_EXISTS: 'f' })
  assert.equal(imported.status, 0, imported.stderr)
  const commands = await readFile(log, 'utf8')
  assert.match(commands, /docker exec -i fixture_postgres psql -U fixture_user -d fixture_db\n/)
  assert.match(commands, /pnpm --silent run db:bootstrap/)
  await writeFile(log, '')
  await writeFile(path.join(root, '.env'), 'BAD-NAME=invalid\n')
  const rejected = run()
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /Nom de variable dotenv invalide/)
  assert.equal(await readFile(log, 'utf8'), '')
})
