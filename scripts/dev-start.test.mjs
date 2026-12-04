import assert from 'node:assert/strict'
import { test } from 'node:test'

import { startDevelopment } from './dev-start.mjs'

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
