import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { getGazetteerConfig } from './gazetteer-config.js'
import { validateGazetteer } from './gazetteer-data.js'
import { downloadSourceLabel, prepareGazetteer } from './gazetteer-setup.js'
import { createFixture } from './test-support/fixture.js'

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-setup-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'source.sqlite')
  createFixture(source)
  return { dir, bytes: await readFile(source), dbPath: path.join(dir, 'data', 'gazetteer.sqlite') }
}

test('a valid local file is reused even in always mode without network or confirmation', async (t) => {
  const { dir } = await fixture(t)
  const dbPath = path.join(dir, 'source.sqlite')
  await prepareGazetteer(
    getGazetteerConfig({ GAZETTEER_DB_PATH: dbPath, GAZETTEER_DOWNLOAD_MODE: 'always' }),
    {
      fetch: async () => {
        throw new Error('Network must not be used')
      },
      confirm: async () => {
        throw new Error('Confirmation must not be used')
      },
    },
  )
})

test('missing data in CI and ask without a terminal never fetch or ask', async (t) => {
  const { dbPath } = await fixture(t)
  for (const downloadMode of ['never', 'ask']) {
    const config = getGazetteerConfig(
      { CI: 'true', GAZETTEER_DB_PATH: dbPath, GAZETTEER_DOWNLOAD_MODE: downloadMode },
      true,
    )
    await assert.rejects(
      prepareGazetteer(config, {
        fetch: async () => {
          assert.fail('Unexpected download')
        },
        confirm: async () => {
          assert.fail('Unexpected interaction')
        },
        log: () => {},
      }),
      /Téléchargement désactivé|Confirmation impossible/,
    )
  }
})

test('interactive approval installs a validated file; refusal leaves no destination', async (t) => {
  const { bytes, dbPath } = await fixture(t)
  const config = getGazetteerConfig(
    { GAZETTEER_DB_PATH: dbPath, GAZETTEER_DOWNLOAD_MODE: 'ask' },
    true,
  )
  await assert.rejects(
    prepareGazetteer(config, {
      confirm: async () => false,
      log: () => {},
      fetch: async () => {
        assert.fail('Unexpected download')
      },
    }),
    /refusée/,
  )
  await assert.rejects(readFile(dbPath), { code: 'ENOENT' })
  await prepareGazetteer(config, {
    confirm: async () => true,
    fetch: async () => new Response(bytes),
    log: () => {},
  })
  await validateGazetteer(dbPath)
  assert.deepEqual(await readFile(dbPath), bytes)
  assert.deepEqual(await readdir(path.dirname(dbPath)), ['gazetteer.sqlite'])
})

test('HTTP errors, HTML, truncation, checksum mismatch and network errors leave no installed or temporary file', async (t) => {
  const { bytes, dbPath } = await fixture(t)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
  })
  const failures: { fetch: typeof fetch; sha256?: string }[] = [
    { fetch: async () => new Response('missing', { status: 404 }) },
    { fetch: async () => new Response('<html>Error</html>') },
    { fetch: async () => new Response(bytes.subarray(0, 100)) },
    { fetch: async () => new Response(bytes), sha256: '0'.repeat(64) },
    {
      fetch: async () => {
        throw new Error('https://example.test?secret=hidden')
      },
    },
    {
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 100))
              controller.error(new Error('Interrupted'))
            },
          }),
        ),
    },
  ]
  for (const failure of failures) {
    await assert.rejects(
      prepareGazetteer(
        { ...config, sha256: failure.sha256 },
        { fetch: failure.fetch, log: () => {} },
      ),
      (error) => {
        assert.ok(error instanceof Error)
        assert.doesNotMatch(error.message, /secret=hidden/)
        return true
      },
    )
    assert.deepEqual(await readdir(path.dirname(dbPath)), [])
  }
})

test('timeout covers response streaming and cleans partial data', async (t) => {
  const { dbPath } = await fixture(t)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
    GAZETTEER_DOWNLOAD_TIMEOUT_MS: '50',
  })
  const timer = setInterval(() => {}, 100)
  t.after(async () => {
    clearInterval(timer)
  })
  await assert.rejects(
    prepareGazetteer(config, {
      log: () => {},
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0]))
            },
          }),
        ),
    }),
    /Délai.*dépassé/,
  )
  assert.deepEqual(await readdir(path.dirname(dbPath)), [])
})

test('invalid existing data requires interactive consent or explicit replacement', async (t) => {
  const { bytes, dir } = await fixture(t)
  const dbPath = path.join(dir, 'invalid.sqlite')
  await writeFile(dbPath, 'invalid existing file')
  const config = getGazetteerConfig(
    { GAZETTEER_DB_PATH: dbPath, GAZETTEER_DOWNLOAD_MODE: 'always' },
    true,
  )
  await assert.rejects(
    prepareGazetteer(config, {
      fetch: async () => {
        assert.fail('Unexpected download')
      },
    }),
    /Remplacement explicite/,
  )
  await assert.rejects(
    prepareGazetteer(config, {
      replace: true,
      fetch: async () => new Response('invalid replacement'),
      log: () => {},
    }),
    /invalide/,
  )
  assert.equal(await readFile(dbPath, 'utf8'), 'invalid existing file')
  await prepareGazetteer(config, {
    replace: true,
    fetch: async () => new Response(bytes),
    log: () => {},
  })
  await validateGazetteer(dbPath)
  await writeFile(dbPath, 'invalid existing file')
  let question = ''
  await prepareGazetteer(
    { ...config, downloadMode: 'ask' },
    {
      confirm: async (value) => {
        question = value
        return true
      },
      fetch: async () => new Response(bytes),
      log: () => {},
    },
  )
  assert.match(question, /remplacer/)
  await validateGazetteer(dbPath)
})

test('check mode never downloads or replaces, and signed URLs are redacted', async (t) => {
  const { dbPath } = await fixture(t)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
  })
  await assert.rejects(
    prepareGazetteer(config, {
      checkOnly: true,
      fetch: async () => {
        assert.fail('Unexpected download')
      },
    }),
    /absent/,
  )
  assert.equal(
    downloadSourceLabel('https://example.test/data.sqlite?signature=secret#secret'),
    'https://example.test/data.sqlite',
  )
})

test('concurrent preparations do not overwrite a file installed in the meantime', async (t) => {
  const { dbPath, bytes } = await fixture(t)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
    GAZETTEER_SHA256: createHash('sha256').update(bytes).digest('hex'),
  })
  const options = { log: () => {}, fetch: async () => new Response(bytes) }
  await Promise.all([prepareGazetteer(config, options), prepareGazetteer(config, options)])
  assert.deepEqual(await readFile(dbPath), bytes)
  assert.deepEqual(await readdir(path.dirname(dbPath)), ['gazetteer.sqlite'])
})

test('a concurrent installation invalidates prior consent, even with --replace', async (t) => {
  const { dir, bytes } = await fixture(t)
  const dbPath = path.join(dir, 'target.sqlite')
  const config = getGazetteerConfig(
    { GAZETTEER_DB_PATH: dbPath, GAZETTEER_DOWNLOAD_MODE: 'ask' },
    true,
  )
  const other = path.join(dir, 'other.sqlite')
  createFixture(other, 'commune')
  const winner = await readFile(other)
  for (const replace of [false, true]) {
    await writeFile(dbPath, 'invalid')
    await assert.rejects(
      prepareGazetteer(config, {
        replace,
        confirm: async () => true,
        log: () => {},
        fetch: async () => {
          await prepareGazetteer(config, {
            confirm: async () => true,
            fetch: async () => new Response(winner),
            log: () => {},
          })
          return new Response(bytes)
        },
      }),
      /cible a changé/,
    )
    assert.deepEqual(await readFile(dbPath), winner)
  }
})

test('an existing replacement lock is never removed or bypassed', async (t) => {
  const { dir, bytes } = await fixture(t)
  const dbPath = path.join(dir, 'target.sqlite')
  const lock = `${dbPath}.replace.lock`
  await writeFile(dbPath, 'invalid')
  await mkdir(lock)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
  })
  await assert.rejects(
    prepareGazetteer(config, {
      replace: true,
      log: () => {},
      fetch: async () => new Response(bytes),
    }),
    /verrou/,
  )
  assert.equal(await readFile(dbPath, 'utf8'), 'invalid')
  assert.deepEqual(await readdir(lock), [])
})

test('failed cleanup preserves the installation result and the original error', async (t) => {
  const { dbPath, bytes } = await fixture(t)
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_MODE: 'always',
  })
  const messages: string[] = []
  const log = (message: string) => messages.push(message)
  const cleanup = t.mock.method(fs, 'rm', async () => {
    throw new Error('sensitive cleanup detail')
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(
      prepareGazetteer(config, { log, fetch: async () => new Response(null, { status: 404 }) }),
      /HTTP 404/,
    )
    for (const replace of [false, true]) {
      await prepareGazetteer(config, { log, replace, fetch: async () => new Response(bytes) })
      assert.deepEqual(await readFile(dbPath), bytes)
    }
    assert.equal(messages.filter((message) => message.includes('nettoyage')).length, 3)
    assert.doesNotMatch(messages.join(' '), /sensitive/)
  } finally {
    cleanup.mock.restore()
    syncBuiltinESMExports()
  }
})
