import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('startup reports missing Gazetteer before importing RabbitMQ or native Gazetteer', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-start-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dbPath = path.join(dir, 'absent.sqlite')
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', fileURLToPath(new URL('./index.ts', import.meta.url))],
    {
      env: {
        PATH: process.env.PATH,
        CI: 'true',
        NODE_ENV: 'production',
        GAZETTEER_DB_PATH: dbPath,
      },
      encoding: 'utf8',
      timeout: 10000,
    },
  )
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /fichier Gazetteer est absent/)
  assert.match(result.stderr, /gazetteer:setup/)
  assert.ok(result.stderr.includes(dbPath))
  assert.doesNotMatch(result.stderr, /RABBITMQ_HOST|En écoute|bindings file/)
})
