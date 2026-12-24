import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDirectory = fileURLToPath(new URL('.', import.meta.url))

test('the API artifact keeps the container listener aligned with the published target', async () => {
  const override = await readFile(
    new URL('../apps/ban-core-api/compose.override.yml', import.meta.url),
    'utf8',
  )
  assert.match(override, /"\$\{BAN_CORE_API_PORT:-3001\}:3000"/)
  assert.ok(override.includes('BAN_CORE_API_PORT: "3000"'))
  assert.match(override, /MONGO_DB: "\$\{MONGO_DB:-ban\}"/)
  const writer = await readFile(
    new URL('../apps/ban-core-writer/compose.override.yml', import.meta.url),
    'utf8',
  )
  assert.match(writer, /ban-core-writer:\s+environment:\s+MONGO_DB: "\$\{MONGO_DB:-ban\}"/)
})

test('Docker artifacts use the repository Node pin and reject invalid pins before cleanup', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ban-artifacts-docker-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source')
  const cwd = path.join(root, 'caller')
  const bin = path.join(root, 'bin')
  const archives = path.join(root, 'archives')
  const log = path.join(root, 'docker.log')
  for (const directory of [path.join(source, 'scripts'), cwd, bin, archives]) {
    await mkdir(directory, { recursive: true })
  }
  for (const name of ['run-artifacts.sh', 'node-version.sh', 'load-env.mjs']) {
    await copyFile(path.join(scriptDirectory, name), path.join(source, 'scripts', name))
  }
  await writeFile(path.join(source, '.nvmrc'), '26.99.7\n')
  await writeFile(path.join(cwd, '.nvmrc'), '0.0.1\n')
  await writeFile(path.join(cwd, 'fixture.env'), 'NODE_IMAGE_VERSION=0.0.2\n')
  await writeFile(log, '')
  for (const [command, body] of Object.entries({
    docker: 'printf "%s\\n" "$*" >> "$TEST_DOCKER_LOG"',
    fzf: 'exit 1',
    gh: 'cp "$TEST_ARCHIVE_DIR"/*.tar.gz "$5/"',
  })) {
    await writeFile(path.join(bin, command), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  const deploy = path.join(root, 'deploy')
  await mkdir(path.join(deploy, 'dist'), { recursive: true })
  await writeFile(path.join(deploy, 'dist/index.js'), '// Synthetic artifact\n')
  const packed = spawnSync(
    'tar',
    ['-C', deploy, '-czf', path.join(archives, 'apps-fixture.tar.gz'), '.'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(packed.status, 0, packed.stderr)
  const run = (extra = {}) =>
    spawnSync(
      'bash',
      [
        path.join(source, 'scripts/run-artifacts.sh'),
        '--mode',
        'docker',
        '--run',
        '123',
        '--env-file',
        'fixture.env',
      ],
      {
        cwd,
        env: {
          PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          TEST_ARCHIVE_DIR: archives,
          TEST_DOCKER_LOG: log,
          ...extra,
        },
        encoding: 'utf8',
        timeout: 10_000,
      },
    )
  const result = run()
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Lancement BAN demandé/)
  const compose = await readFile(
    path.join(cwd, '.services/docker-compose.ban.generated.yml'),
    'utf8',
  )
  assert.match(compose, /image: node:26\.99\.7/)
  assert.doesNotMatch(compose, /image: node:0\.0\.[12]/)
  assert.match(await readFile(log, 'utf8'), /up -d/)

  const preserved = path.join(cwd, '.services/preserved')
  await writeFile(preserved, 'existing artifact')
  await writeFile(log, '')
  await writeFile(path.join(cwd, 'fixture.env'), 'MONGO_DB=file_database\n')
  const conflict = run({ MONGO_DB: 'terminal_database' })
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /Conflit.*MONGO_DB/)
  assert.doesNotMatch(conflict.stderr, /file_database|terminal_database/)
  assert.equal(await readFile(preserved, 'utf8'), 'existing artifact')
  assert.doesNotMatch(await readFile(log, 'utf8'), /compose/)

  await writeFile(path.join(source, '.nvmrc'), '26\n')
  await writeFile(log, '')
  const rejected = run()
  assert.ifError(rejected.error)
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /version Node.js exacte/)
  assert.equal(await readFile(preserved, 'utf8'), 'existing artifact')
  assert.doesNotMatch(await readFile(log, 'utf8'), /compose/)
})

test('local artifacts launch apps and skip packages and nested dist', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ban-artifacts-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bin = path.join(root, 'bin')
  const archives = path.join(root, 'archives')
  const log = path.join(root, 'launches.jsonl')
  await mkdir(bin)
  await mkdir(archives)
  await writeFile(log, '')
  await writeFile(
    path.join(root, 'fixture.env'),
    'RABBIT_URL=fixture-rabbit\nPG_URI=fixture-postgres\nMONGO_URI=fixture-mongo\nenv_exports=dotenv-kept\n',
  )
  // Les commandes externes sont simulées ; tar et Node restent réels.
  for (const [command, body] of Object.entries({
    docker: 'exit 0',
    fzf: 'exit 1',
    gh: 'cp "$TEST_ARCHIVE_DIR"/*.tar.gz "$5/"',
  })) {
    await writeFile(path.join(bin, command), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  const entrypoint = `const { appendFileSync } = require('node:fs')
appendFileSync(process.env.TEST_LAUNCH_LOG, JSON.stringify({
  cwd: process.cwd(),
  exports: process.env.env_exports,
  database: process.env.MONGO_DB,
  env: [process.env.RABBIT_URL, process.env.PG_URI, process.env.MONGO_URI],
}) + '\\n')
`
  for (const service of ['apps-alpha', 'apps-beta service', 'packages-helper']) {
    const deploy = path.join(root, service)
    for (const directory of ['dist', 'node_modules/dependency/dist']) {
      await mkdir(path.join(deploy, directory), { recursive: true })
      await writeFile(path.join(deploy, directory, 'index.js'), entrypoint)
    }
    const packed = spawnSync(
      'tar',
      ['-C', deploy, '-czf', path.join(archives, `${service}.tar.gz`), '.'],
      { encoding: 'utf8' },
    )
    assert.equal(packed.status, 0, packed.stderr)
  }
  for (const external of [undefined, 'shell-kept']) {
    await writeFile(log, '')
    const result = spawnSync(
      'bash',
      [
        path.join(scriptDirectory, 'run-artifacts.sh'),
        '--mode',
        'local',
        '--run',
        '123',
        '--env-file',
        'fixture.env',
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
        env: {
          PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}:/usr/bin:/bin`,
          TEST_ARCHIVE_DIR: archives,
          TEST_LAUNCH_LOG: log,
          ...(external ? { env_exports: external, MONGO_DB: 'fixture_db' } : {}),
        },
      },
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    const launches = (await readFile(log, 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
    assert.deepEqual(
      launches.sort((a, b) => a.cwd.localeCompare(b.cwd)),
      ['alpha', 'beta service'].map((service) => ({
        cwd: path.join(root, '.services/apps', service),
        exports: external ?? 'dotenv-kept',
        database: external ? 'fixture_db' : 'ban',
        env: ['fixture-rabbit', 'fixture-postgres', 'fixture-mongo'],
      })),
    )
    assert.match(result.stdout, /▶️ apps\/alpha/)
    assert.match(result.stdout, /▶️ apps\/beta service/)
  }

  await writeFile(path.join(root, 'fixture.env'), 'BAD-NAME=invalid\n')
  await writeFile(log, '')
  const rejected = spawnSync(
    'bash',
    [
      path.join(scriptDirectory, 'run-artifacts.sh'),
      '--mode',
      'local',
      '--run',
      '123',
      '--env-file',
      'fixture.env',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
    },
  )
  assert.ifError(rejected.error)
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /Nom de variable dotenv invalide/)
  assert.doesNotMatch(rejected.stdout, /Téléchargement des artifacts|Démarrage infra/)
  assert.equal(await readFile(log, 'utf8'), '')
})

async function setup(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gazetteer-artifacts-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'bin')
  const scripts = path.join(dir, 'scripts')
  await mkdir(bin)
  await mkdir(scripts)
  for (const name of ['run-artifacts.sh', 'node-version.sh', 'load-env.mjs']) {
    await copyFile(new URL(`./${name}`, import.meta.url), path.join(scripts, name))
  }
  await copyFile(new URL('../.nvmrc', import.meta.url), path.join(dir, '.nvmrc'))
  await writeFile(
    path.join(bin, 'docker'),
    `#!/bin/bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$*" in
  *"run --rm --no-deps"*) exit "$PREPARATION_STATUS" ;;
  *"config --services"*) printf 'rabbitmq\nold-district\nother\n' ;;
esac
`,
    { mode: 0o755 },
  )
  await writeFile(
    path.join(bin, 'gh'),
    '#!/bin/bash\nmkdir -p .artifacts\ncp "$OLD_ARCHIVE" .artifacts/apps-old-district.tar.gz\ncp "$OTHER_ARCHIVE" .artifacts/apps-other.tar.gz\n',
    { mode: 0o755 },
  )
  await writeFile(path.join(bin, 'fzf'), '#!/bin/bash\nexit 1\n', { mode: 0o755 })
  const worker =
    "require('node:fs').appendFileSync(process.env.WORKER_LOG, JSON.stringify({cwd:process.cwd(),db:process.env.GAZETTEER_DB_PATH,mode:process.env.GAZETTEER_DOWNLOAD_MODE})+'\\n')"
  for (const name of ['old-district', 'other']) {
    const service = path.join(dir, name)
    await mkdir(path.join(service, 'dist'), { recursive: true })
    await writeFile(path.join(service, 'dist', 'index.js'), worker)
    if (name === 'old-district') {
      await writeFile(
        path.join(service, 'dist', 'gazetteer-cli.js'),
        'process.exitCode = Number(process.env.PREPARATION_STATUS)\n',
      )
      await copyFile(
        new URL('../apps/old-district/compose.override.yml', import.meta.url),
        path.join(service, 'compose.override.yml'),
      )
    }
    const tar = spawnSync('tar', ['-czf', path.join(dir, `${name}.tar.gz`), '-C', service, '.'], {
      encoding: 'utf8',
    })
    assert.equal(tar.status, 0, tar.stderr)
  }
  const envFile = path.join(dir, 'test.env')
  await writeFile(
    envFile,
    'RABBITMQ_HOST=localhost\nRABBIT_URL=amqp://localhost:1\nPG_HOST=localhost\nPG_URI=postgres://localhost:1/unused\nPG_URL=postgres://localhost:1/unused\nMONGO_HOST=localhost\nMONGO_URI=mongodb://localhost:1/unused\nGAZETTEER_DOWNLOAD_MODE=always\n',
  )
  return {
    dir,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      CI: 'true',
      RUN_ID: '1',
      ENV_FILE: envFile,
      DOCKER_LOG: path.join(dir, 'docker.log'),
      WORKER_LOG: path.join(dir, 'workers.log'),
      OLD_ARCHIVE: path.join(dir, 'old-district.tar.gz'),
      OTHER_ARCHIVE: path.join(dir, 'other.tar.gz'),
      GAZETTEER_DOWNLOAD_MODE: 'never',
    },
  }
}

test('Docker artifacts prepare the named volume and exclude only old-district when preparation fails', async (t) => {
  const { dir, env } = await setup(t)
  const result = spawnSync('bash', ['scripts/run-artifacts.sh', '--mode', 'docker'], {
    cwd: dir,
    env: { ...env, PREPARATION_STATUS: '1' },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  const log = await readFile(env.DOCKER_LOG, 'utf8')
  assert.match(log, /run --rm --no-deps -T old-district node dist\/gazetteer-cli.js/)
  assert.match(log, /old-district\/compose.override.yml/)
  assert.match(log, /up -d rabbitmq other/)
  assert.match(result.stdout, /le merger attend sa contribution/)
  assert.match(result.stdout, /redémarrer uniquement old-district.*messages RabbitMQ/)
})

test('local artifacts keep Gazetteer outside the replaced services and launch the actual dist folders', async (t) => {
  const { dir, env } = await setup(t)
  const result = spawnSync('bash', ['scripts/run-artifacts.sh', '--mode', 'local'], {
    cwd: dir,
    env: { ...env, PREPARATION_STATUS: '0' },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  const workers = (await readFile(env.WORKER_LOG, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(workers.length, 2)
  const old = workers.find((worker) => worker.cwd.endsWith('/old-district'))
  assert.equal(old.db, path.join(dir, '.data/old-district/gazetteer.sqlite'))
  assert.equal(old.mode, 'never')
})

test('local artifacts still launch other services after refused Gazetteer preparation', async (t) => {
  const { dir, env } = await setup(t)
  const result = spawnSync('bash', ['scripts/run-artifacts.sh', '--mode', 'local'], {
    cwd: dir,
    env: { ...env, PREPARATION_STATUS: '1' },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  const workers = (await readFile(env.WORKER_LOG, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(workers.length, 1)
  assert.ok(workers[0].cwd.endsWith('/other'))
  assert.match(result.stdout, /redémarrer uniquement old-district.*messages RabbitMQ/)
})

for (const mode of ['local', 'docker']) {
  test(`a degraded ${mode} launch protects the broker and artifacts until recovery`, async (t) => {
    const { dir, env } = await setup(t)
    const run = (status) =>
      spawnSync('bash', ['scripts/run-artifacts.sh', '--mode', mode], {
        cwd: dir,
        env: { ...env, PREPARATION_STATUS: status },
        encoding: 'utf8',
        timeout: 10000,
      })
    const first = run('1')
    assert.equal(first.status, 0, first.stderr)
    const service = path.join(dir, '.services')
    const preserved = path.join(service, 'preserved')
    await writeFile(preserved, 'existing artifact')
    await writeFile(env.DOCKER_LOG, '')

    const retry = run('0')
    assert.equal(retry.status, 1)
    assert.match(retry.stderr, /Reprise des artefacts/)
    assert.doesNotMatch(await readFile(env.DOCKER_LOG, 'utf8'), /compose/)
    assert.equal(await readFile(preserved, 'utf8'), 'existing artifact')

    await rmdir(path.join(service, '.old-district-paused'))
    const next = run('0')
    assert.equal(next.status, 0, next.stderr)
    assert.match(await readFile(env.DOCKER_LOG, 'utf8'), /up -d/)
  })
}
