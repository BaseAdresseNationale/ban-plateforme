import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

test('development preserves env_exports from dotenv or shell and stops on loader failure', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ban-dev-start-test-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scripts = path.join(root, 'scripts')
  const bin = path.join(root, 'bin')
  const log = path.join(root, 'commands.log')
  await mkdir(scripts)
  await mkdir(bin)
  for (const name of ['dev-start.sh', 'load-env.mjs'])
    await copyFile(new URL(`./${name}`, import.meta.url), path.join(scripts, name))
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
      expected === null ? '' : `infra ${expected}\npnpm ${expected}\n`,
    )
  }
})
