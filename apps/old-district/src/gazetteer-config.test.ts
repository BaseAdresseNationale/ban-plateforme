import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'

import { getGazetteerConfig, serviceRoot } from './gazetteer-config.js'

test('default policy follows TTY and CI, explicit policy takes precedence', () => {
  assert.equal(getGazetteerConfig({}, true).downloadMode, 'ask')
  assert.equal(getGazetteerConfig({}, false).downloadMode, 'never')
  assert.equal(getGazetteerConfig({ CI: 'true' }, true).downloadMode, 'never')
  assert.equal(getGazetteerConfig({ CI: 'false' }, true).downloadMode, 'ask')
  assert.equal(
    getGazetteerConfig({ CI: '1', GAZETTEER_DOWNLOAD_MODE: 'always' }, true).downloadMode,
    'always',
  )
  assert.equal(
    getGazetteerConfig({ CI: '1', GAZETTEER_DOWNLOAD_MODE: 'ask' }, true).canPrompt,
    false,
  )
})

test('paths are independent of cwd and options are parsed strictly', () => {
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: 'custom/reference.sqlite',
    GAZETTEER_DOWNLOAD_TIMEOUT_MS: '1000',
    GAZETTEER_SHA256: 'A'.repeat(64),
  })
  assert.equal(config.dbPath, path.join(serviceRoot, 'custom/reference.sqlite'))
  assert.equal(config.timeoutMs, 1000)
  assert.equal(config.sha256, 'a'.repeat(64))
  for (const env of [
    { GAZETTEER_DOWNLOAD_MODE: 'yes' },
    { GAZETTEER_DOWNLOAD_TIMEOUT_MS: '0' },
    { GAZETTEER_DOWNLOAD_TIMEOUT_MS: 'Infinity' },
    { GAZETTEER_DOWNLOAD_TIMEOUT_MS: '1.5' },
    { GAZETTEER_DOWNLOAD_TIMEOUT_MS: '2147483648' },
    { GAZETTEER_DOWNLOAD_URL: 'ftp://example.test/a' },
    { GAZETTEER_DOWNLOAD_URL: 'https://user:secret@example.test/a' },
    { GAZETTEER_DOWNLOAD_URL: 'not-an-url' },
    { GAZETTEER_SHA256: 'wrong' },
  ])
    assert.throws(() => getGazetteerConfig(env))
})
