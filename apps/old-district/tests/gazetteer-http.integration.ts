import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { getGazetteerConfig } from '../src/gazetteer-config.js'
import { prepareGazetteer } from '../src/gazetteer-setup.js'
import { createFixture } from '../src/test-support/fixture.js'

const execute = promisify(execFile)

test('real HTTP download and source/compiled CLIs prepare the same SQLite format without RabbitMQ', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'source.sqlite')
  createFixture(source)
  const bytes = await readFile(source)
  let requests = 0
  const server = createServer((_request, response) => {
    requests++
    response.writeHead(200, { 'content-length': bytes.length })
    response.end(bytes)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    server.closeAllConnections()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = `http://127.0.0.1:${address.port}/gazetteer.sqlite`
  for (const [name, args] of [
    [
      'source',
      ['--import', 'tsx', fileURLToPath(new URL('../src/gazetteer-cli.ts', import.meta.url))],
    ],
    ['compiled', [fileURLToPath(new URL('../dist/gazetteer-cli.js', import.meta.url))]],
  ] as const) {
    const dbPath = path.join(dir, name, 'gazetteer.sqlite')
    const options = {
      env: {
        PATH: process.env.PATH,
        CI: 'true',
        GAZETTEER_DOWNLOAD_MODE: 'always',
        GAZETTEER_DOWNLOAD_URL: url,
        GAZETTEER_DB_PATH: dbPath,
        GAZETTEER_DOWNLOAD_TIMEOUT_MS: '5000',
        GAZETTEER_SHA256: createHash('sha256').update(bytes).digest('hex'),
      },
      timeout: 10000,
    }
    const result = await execute(process.execPath, [...args], options)
    assert.match(result.stdout, /Gazetteer prêt/)
    assert.deepEqual(await readFile(dbPath), bytes)
    await execute(process.execPath, [...args, '--check'], options)
    await execute(process.execPath, [...args], options)
  }
  assert.equal(requests, 2, 'Only missing databases should cause a network request')
})

test('real HTTP stalled response is aborted without leaving partial data', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-length': 100000 })
    response.write('partial response')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    server.closeAllConnections()
    return new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const dbPath = path.join(dir, 'data', 'gazetteer.sqlite')
  const config = getGazetteerConfig({
    GAZETTEER_DB_PATH: dbPath,
    GAZETTEER_DOWNLOAD_URL: `http://127.0.0.1:${address.port}/slow`,
    GAZETTEER_DOWNLOAD_MODE: 'always',
    GAZETTEER_DOWNLOAD_TIMEOUT_MS: '100',
  })
  await assert.rejects(prepareGazetteer(config, { log: () => {} }), /Délai.*dépassé/)
  assert.deepEqual(await readdir(path.dirname(dbPath)), [])
})
