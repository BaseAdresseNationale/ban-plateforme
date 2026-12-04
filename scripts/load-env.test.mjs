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
