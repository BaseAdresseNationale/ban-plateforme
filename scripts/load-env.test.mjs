import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

import { environmentExports } from './load-env.mjs'

test('dotenv values preserve external configuration, spaces, apostrophes and literal shell expressions', () => {
  const content = [
    'GAZETTEER_DOWNLOAD_MODE=always',
    'GAZETTEER_DB_PATH="/tmp/with space/it\'s.sqlite"',
    "LITERAL='$(printf injected) $HOME \\ backtick `printf injected`'",
  ].join('\n')
  const script = environmentExports(content, { GAZETTEER_DOWNLOAD_MODE: 'never' })
  assert.doesNotMatch(script, /export GAZETTEER_DOWNLOAD_MODE/)
  const result = spawnSync(
    'bash',
    [
      '-c',
      `${script}\nnode -e 'console.log(JSON.stringify([process.env.GAZETTEER_DB_PATH,process.env.LITERAL]))'`,
    ],
    { encoding: 'utf8', env: { PATH: process.env.PATH } },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    "/tmp/with space/it's.sqlite",
    '$(printf injected) $HOME \\ backtick `printf injected`',
  ])
})

test('selected dotenv conflicts are rejected without revealing values', () => {
  assert.throws(
    () =>
      environmentExports('PG_PASSWORD=file-secret\n', { PG_PASSWORD: 'shell-secret' }, [
        'PG_PASSWORD',
      ]),
    { message: 'Conflit entre le terminal et .env pour : PG_PASSWORD.' },
  )
  assert.throws(() => environmentExports('PG_DB=fixture\n', { PG_DB: '' }, ['PG_DB']), /PG_DB/)
  assert.equal(environmentExports('PG_DB=fixture\n', { PG_DB: 'fixture' }, ['PG_DB']), '')
  assert.equal(environmentExports('PG_DB=fixture\n', {}, ['PG_DB']), "export PG_DB='fixture'")
  assert.equal(environmentExports('PG_DB=fixture\n', { PG_DB: 'external' }), '')
})
