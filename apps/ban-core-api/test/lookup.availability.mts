/** Compiled API and real databases/broker. Cut only the API links to its own disposable services. */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fixtureCsv, startTestPipeline, waitFor } from './support/pipeline-fixture.mjs'

test('cancels a pending setup and unregisters both signal handlers', {
  skip: process.env.RUN_LOOKUP_AVAILABILITY_TESTS !== '1',
}, async () => {
  const handlers = () => [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]
  const before = handlers()
  const pipeline = startTestPipeline()
  await pipeline.stop()
  await assert.rejects(pipeline.ready, { name: 'AbortError' })
  assert.deepEqual(handlers(), before)
})

test('isolates dependency failures at startup and reconnects without restarting HTTP', {
  skip: process.env.RUN_LOOKUP_AVAILABILITY_TESTS !== '1',
  timeout: 180_000,
}, async (t) => {
  const pipeline = startTestPipeline(true)
  t.after(pipeline.stop)
  const fixture = await pipeline.ready
  const { links, base } = fixture
  assert.ok(links)
  const get = async (path: string, expected: number, options?: RequestInit) => {
    const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(20_000) })
    assert.equal(response.status, expected, path)
    const text = await response.text()
    assert.doesNotMatch(text, /lookup-test-only|127\.0\.0\.1|ECONN|postgresql:|mongodb:/)
    return text
  }
  let previous = ''
  const waitHealth = (...unavailable: string[]) =>
    waitFor(async () => {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) })
      const body = await response.json()
      const state = body.unavailable?.join(',') ?? body.status
      if (state !== previous) {
        console.info('[availability] health', state)
        previous = state
      }
      return unavailable.length
        ? response.status === 503 &&
            body.status === 'degraded' &&
            JSON.stringify(body.unavailable) === JSON.stringify(unavailable)
        : response.status === 200 && body.status === 'ok'
    }, 40_000)
  const refuseBal = () =>
    get('/bal/text', 503, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: fixtureCsv,
    })
  const report = '/api/reports/exports/synthetic-missing'
  const diff = '/api/data/diff/96?from=2026-01-01&to=2026-01-02'
  assert.equal(await get('/ping', 200), 'pong')
  await waitHealth('mongodb', 'postgresql', 'rabbitmq')
  await get('/api/lookup/v1/96001', 503)
  await refuseBal()
  await get(report, 503)
  for (const connection of Object.values(links)) connection.set(true)
  await waitHealth()
  await fixture.submit()
  await waitFor(async () => (await fixture.get('96001')).status === 200)

  links.mongodb.set(false)
  await waitHealth('mongodb')
  await get('/api/lookup/v1/96001', 503)
  await get(report, 404)
  links.mongodb.set(true)
  await waitHealth()
  await get('/api/lookup/v1/96001', 200)

  links.postgresql.set(false)
  await waitHealth('postgresql')
  await get(report, 503)
  await get('/api/data/full/96', 503)
  await get(diff, 503)
  await get('/api/lookup/v1/96001', 200)
  links.postgresql.set(true)
  await waitHealth()
  await get(report, 404)

  links.rabbitmq.set(false)
  await waitHealth('rabbitmq')
  await refuseBal()
  assert.deepEqual(JSON.parse(await get('/api/data/full/96', 503)).response, {})
  assert.deepEqual(JSON.parse(await get(diff, 503)).response, {})
  await get('/api/lookup/v1/96001', 200)
  await get(report, 404)
  links.rabbitmq.set(true)
  await waitHealth()
  await fixture.submit()
  assert.equal(fixture.parsed.length, 2)
  // No export consumer bound. The failed publication still has a registered report.
  for (const path of ['/api/data/full/96', diff]) {
    const { token } = JSON.parse(await get(path, 503)).response
    assert.ok(typeof token === 'string' && token.length > 0)
    const report = JSON.parse(await get(`/api/reports/exports/${token}`, 200))
    assert.ok(report.response.token === token)
    assert.equal(report.response.status, 'error')
  }
})
