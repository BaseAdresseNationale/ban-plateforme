import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const script = new URL('./clean-dist.mjs', import.meta.url)

test('cleaning removes only the current workspace build, including stale tests', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ban-clean-dist-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const scripts = path.join(root, 'scripts')
  const component = path.join(root, 'apps', 'sample')
  const sibling = path.join(root, 'packages', 'sibling')
  await mkdir(scripts)
  for (const directory of [component, sibling]) {
    await mkdir(path.join(directory, 'dist'), { recursive: true })
    await writeFile(path.join(directory, 'package.json'), '{}')
    await writeFile(path.join(directory, 'dist', 'old.test.js'), 'stale build')
  }
  await writeFile(path.join(component, 'source.ts'), 'source kept')
  await copyFile(script, path.join(scripts, 'clean-dist.mjs'))
  const run = (cwd) =>
    spawnSync(process.execPath, [path.join(scripts, 'clean-dist.mjs')], {
      cwd,
      encoding: 'utf8',
    })

  const cleaned = run(component)
  assert.equal(cleaned.status, 0, cleaned.stderr)
  await assert.rejects(readFile(path.join(component, 'dist', 'old.test.js')), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(component, 'source.ts'), 'utf8'), 'source kept')
  assert.equal(await readFile(path.join(sibling, 'dist', 'old.test.js'), 'utf8'), 'stale build')
  assert.equal(run(component).status, 0, 'a clean build directory may be absent')

  const rejected = run(root)
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /Nettoyage refusé/)
  assert.equal(await readFile(path.join(sibling, 'dist', 'old.test.js'), 'utf8'), 'stale build')
})
