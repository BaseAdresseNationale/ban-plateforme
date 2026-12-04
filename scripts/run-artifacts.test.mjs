import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

async function setup(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gazetteer-artifacts-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'bin')
  await mkdir(bin)
  for (const name of ['run-artifacts.sh', 'load-env.mjs']) {
    await copyFile(new URL(`./${name}`, import.meta.url), path.join(dir, name))
  }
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
  const result = spawnSync('bash', ['run-artifacts.sh', '--mode', 'docker'], {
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
  assert.match(result.stdout, /sans rattrapage automatique/)
})

test('local artifacts keep Gazetteer outside the replaced services and launch the actual dist folders', async (t) => {
  const { dir, env } = await setup(t)
  const result = spawnSync('bash', ['run-artifacts.sh', '--mode', 'local'], {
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
  const result = spawnSync('bash', ['run-artifacts.sh', '--mode', 'local'], {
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
})
