import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDirectory = fileURLToPath(new URL('.', import.meta.url))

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
          ...(external ? { env_exports: external } : {}),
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
