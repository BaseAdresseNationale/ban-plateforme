import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { startDevelopment } from './dev-start.mjs'

test('development preserves env_exports from dotenv or shell and stops on loader failure', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ban-dev-start-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scripts = path.join(root, 'scripts')
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'commands.log')
  await mkdir(scripts)
  await mkdir(bin)
  for (const name of ['dev-start.sh', 'dev-start.mjs', 'load-env.mjs'])
    await copyFile(new URL(`./${name}`, import.meta.url), path.join(scripts, name))
  const service = path.join(root, 'apps/old-district/src')
  await mkdir(service, { recursive: true })
  await symlink(
    fileURLToPath(new URL('../node_modules', import.meta.url)),
    path.join(root, 'node_modules'),
    'dir',
  )
  await writeFile(
    path.join(service, 'gazetteer-cli.ts'),
    `
import { appendFileSync } from 'node:fs'
appendFileSync(process.env.TEST_LOG, 'prepare ' + process.env.env_exports + '\\n')
`,
  )
  await writeFile(
    path.join(scripts, 'dev-infra-up.sh'),
    '#!/bin/sh\nprintf "infra %s\\n" "$env_exports" >> "$TEST_LOG"\n',
  )
  await writeFile(
    path.join(bin, 'pnpm'),
    '#!/bin/sh\nprintf "pnpm %s\\n" "$env_exports" >> "$TEST_LOG"\n',
    { mode: 0o755 },
  )
  for (const [content, external, expected] of [
    ['env_exports=dotenv-kept\n', {}, 'dotenv-kept'],
    ['env_exports=dotenv-kept\n', { env_exports: 'shell-kept' }, 'shell-kept'],
    ['BAD-NAME=invalid\n', {}, null],
  ]) {
    await writeFile(path.join(root, '.env'), content)
    await writeFile(log, '')
    const result = spawnSync('bash', ['scripts/dev-start.sh'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
        TEST_LOG: log,
        ...external,
      },
    })
    assert.ifError(result.error)
    assert.equal(result.status, expected === null ? 1 : 0, result.stderr)
    assert.equal(
      await readFile(log, 'utf8'),
      expected === null ? '' : `prepare ${expected}\ninfra ${expected}\npnpm ${expected}\n`,
    )
  }
})

test('preparation runs before infra and services, with inherited terminal and environment', () => {
  const calls = []
  const env = { CI: 'true', GAZETTEER_DOWNLOAD_MODE: 'always' }
  const result = startDevelopment(
    (...args) => {
      calls.push(args)
      return { status: 0 }
    },
    env,
    { log() {}, warn() {} },
  )
  assert.equal(result, 0)
  assert.ok(calls[0][1].includes('apps/old-district/src/gazetteer-cli.ts'))
  assert.equal(calls[0][2].stdio, 'inherit')
  assert.equal(calls[0][2].env, env)
  assert.deepEqual(calls[1][1], ['scripts/dev-infra-up.sh'])
  assert.equal(calls[2][0], 'pnpm')
  assert.equal(calls[2][2].env.GAZETTEER_DOWNLOAD_MODE, 'never')
  assert.ok(!calls[2][1].includes('!@ban/old-district'))
})

test('failed or refused preparation excludes only old-district and warns about incomplete results', () => {
  const calls = []
  const warnings = []
  startDevelopment(
    (...args) => {
      calls.push(args)
      return { status: calls.length === 1 ? 1 : 0 }
    },
    {},
    {
      log() {},
      warn(message) {
        warnings.push(message)
      },
    },
  )
  assert.deepEqual(calls[2][1], [
    '--recursive',
    '--parallel',
    '--filter',
    '!@ban/old-district',
    'run',
    'dev',
  ])
  assert.match(warnings[0], /résultats partiels.*sans rattrapage/)
})

test('interruption or infra failure does not start the remaining processes', () => {
  const calls = []
  assert.equal(
    startDevelopment((...args) => {
      calls.push(args)
      return { status: null, signal: 'SIGINT' }
    }),
    130,
  )
  assert.equal(calls.length, 1)
  calls.length = 0
  assert.equal(
    startDevelopment((...args) => {
      calls.push(args)
      return { status: calls.length === 1 ? 0 : 7 }
    }),
    7,
  )
  assert.equal(calls.length, 2)
})
