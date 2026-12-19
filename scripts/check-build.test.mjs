import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const source = new URL('./check-build.mjs', import.meta.url)

test('build inspection rejects an emitted test and a missing runtime entry', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ban-check-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'scripts'))
  await mkdir(path.join(root, 'packages'))
  const component = path.join(root, 'apps', 'sample')
  await mkdir(path.join(component, 'dist'), { recursive: true })
  await writeFile(path.join(component, 'package.json'), '{}')
  await writeFile(path.join(component, 'dist/index.js'), 'export {}')
  const script = path.join(root, 'scripts/check-build.mjs')
  await copyFile(source, script)
  const inspect = () => spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(inspect().status, 0)

  const copiedTest = path.join(component, 'dist/handler.test.js')
  await writeFile(copiedTest, 'unwanted compiled test')
  const rejected = inspect()
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /handler\.test\.js/)
  await rm(copiedTest)
  await rm(path.join(component, 'dist/index.js'))
  const incomplete = inspect()
  assert.equal(incomplete.status, 1)
  assert.match(incomplete.stderr, /dist\/index\.js absent/)
})
