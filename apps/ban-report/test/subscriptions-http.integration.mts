// Contrat transversal façade/service : seuls deux serveurs loopback jetables, aucun service externe.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import express from 'express'

import { createAlertProxy } from '../../ban-core-api/src/routes/alerts/index.js'
import { createReportApp } from '../src/app.js'
import type { SubscriptionStore } from '../src/subscriptions.js'

if (process.env.RUN_BAN_REPORT_HTTP_TESTS !== '1')
  throw new Error('Explicit HTTP test opt-in required')
const internal = 'fictional-internal-token-000000000000'
const userToken = 'u'.repeat(36),
  otherToken = 'o'.repeat(36),
  adminToken = 'a'.repeat(36)
const id = '00000000-0000-4000-8000-000000000001'
let subscription: Record<string, unknown> | undefined
const permitted = (account: { id: string; role: string }) =>
  subscription && (account.role === 'admin' || account.id === subscription.createdBy)
const store: SubscriptionStore = {
  create: async (account, input) =>
    (subscription = {
      ...(input as object),
      id,
      createdBy: account.id,
      createdByEmail: null,
      isActive: true,
      createdAt: '2026-01-01T00:00:00Z',
    }),
  list: async (account) => (permitted(account) && subscription ? [subscription] : []),
  get: async (account) => (permitted(account) ? subscription : undefined),
  patch: async (account, _id, input) => {
    if (!permitted(account)) return undefined
    subscription = { ...subscription, ...(input as object) }
    return subscription
  },
  remove: async (account) => {
    if (!permitted(account)) return false
    subscription = undefined
    return true
  },
}
const servers: ReturnType<express.Express['listen']>[] = []
async function listen(app: express.Express) {
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
    s.once('error', reject)
  })
  servers.push(server)
  const address = server.address()
  assert(address && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}
try {
  const internalApp = createReportApp(
    {
      append: async () => {
        throw new Error('Producer must not run')
      },
    },
    internal,
    undefined,
    { subscriptions: store },
  )
  // Un routeur d'une autre famille de lectures doit rester accessible sans compte propriétaire.
  internalApp.get('/internal/alerts/statuts-communes', (_request, response) =>
    response.json({ ok: true }),
  )
  const reportUrl = await listen(internalApp)
  const app = express()
  app.use(
    '/api/alerts',
    createAlertProxy({
      baseUrl: reportUrl,
      internalToken: internal,
      clientTokens: [],
      accounts: [
        ['owner', userToken, 'user'],
        ['other', otherToken, 'user'],
        ['admin', adminToken, 'admin'],
      ].map(([account, token, role]) => ({
        id: account,
        role: role as 'user' | 'admin',
        tokenSha256: createHash('sha256').update(token).digest('hex'),
      })),
    }),
  )
  const url = await listen(app)
  const call = async (method: string, path: string, token = userToken, body?: unknown) =>
    fetch(`${url}/api/alerts${path}`, {
      method,
      headers: {
        authorization: `Token ${token}`,
        'content-type': 'application/json',
        'x-ban-account-id': 'spoof',
        'x-ban-account-role': 'admin',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  assert.equal(
    (
      await call('POST', '/subscribers', userToken, {
        webhookUrl: 'https://fixture.example.test/hook',
      })
    ).status,
    201,
  )
  assert.equal(subscription?.createdBy, 'owner')
  assert.equal((await call('GET', '/subscribers')).status, 200)
  assert.equal((await call('GET', `/subscription/${id}`)).status, 200)
  assert.equal((await call('GET', `/subscription/${id}`, otherToken)).status, 404)
  assert.equal((await call('GET', `/subscription/${id}`, adminToken)).status, 200)
  assert.equal(
    (await call('PATCH', `/subscription/${id}`, userToken, { isActive: false })).status,
    200,
  )
  assert.equal(
    (
      await call('POST', '/revisions', userToken, {
        revisionId: 'fixture',
        cog: '2A999',
        status: 'info',
      })
    ).status,
    401,
  )
  const list = store.list
  store.list = async () =>
    Array.from({ length: 10_001 }, (_, i) => ({
      ...subscription,
      id: String(i),
      privateField: 'hidden',
    }))
  const large = await call('GET', '/subscribers', adminToken)
  assert.equal(large.status, 200)
  const { response } = (await large.json()) as {
    response: { total: number; subscriptions: Record<string, unknown>[] }
  }
  assert.equal(response.total, 10_001)
  assert.equal(response.subscriptions.length, 10_001)
  assert.equal(response.subscriptions[10_000].id, '10000')
  assert.equal('privateField' in response.subscriptions[10_000], false)
  store.list = async () => [{}]
  assert.equal((await call('GET', '/subscribers', adminToken)).status, 500)
  store.list = list
  assert.equal((await call('DELETE', `/subscription/${id}`)).status, 200)
  assert.equal((await call('GET', `/subscription/${id}`)).status, 404)
  assert.equal(
    (
      await fetch(`${reportUrl}/internal/alerts/statuts-communes`, {
        headers: { authorization: `Token ${internal}` },
      })
    ).status,
    200,
  )
  console.info(
    'Five subscription routes, ownership, forged headers, producer separation and unrelated reads verified',
  )
} finally {
  for (const server of servers.reverse())
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
}
