import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ban-node-version-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'scripts'))
  await mkdir(path.join(root, 'caller'))
  await copyFile(
    new URL('./node-version.sh', import.meta.url),
    path.join(root, 'scripts/node-version.sh'),
  )
  await writeFile(path.join(root, 'caller/.nvmrc'), '0.0.1\n')
  return {
    reference: path.join(root, '.nvmrc'),
    run: () =>
      spawnSync('bash', [path.join(root, 'scripts/node-version.sh')], {
        cwd: path.join(root, 'caller'),
        env: { PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
        timeout: 5000,
      }),
  }
}

test('Node image versions follow the repository reference from any working directory', async (t) => {
  const { reference, run } = await fixture(t)
  for (const [content, expected] of [
    ['26.15.0\n', '26.15.0\n'],
    ['26.99.7\n', '26.99.7\n'],
    ['27.1.2\r\n', '27.1.2\n'],
  ]) {
    await writeFile(reference, content)
    const result = run()
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, expected)
  }
})

test('Node image versions reject missing, floating and malformed references', async (t) => {
  const { reference, run } = await fixture(t)
  for (const content of [
    '',
    '26\n',
    '26.15\n',
    'lts/*\n',
    '26.15.0-alpine\n',
    '26.15.0\nOTHER=value\n',
  ]) {
    await writeFile(reference, content)
    const result = run()
    assert.ifError(result.error)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /version Node.js exacte/)
  }
  await unlink(reference)
  const result = run()
  assert.ifError(result.error)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
})
