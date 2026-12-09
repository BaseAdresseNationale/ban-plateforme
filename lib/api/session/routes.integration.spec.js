import {createHash} from 'node:crypto'
import {jest} from '@jest/globals'
import request from 'supertest'
import {Session} from '../../util/sequelize.js'
import {
  buildApp,
  connectStores,
  useTestToken,
  useFakeProConnect,
  sessionHeader,
  buildSessionClaims,
  purgeFixtures,
  tearDown,
  SESSION_ROUTE_SUB,
  COMMUNE_SIRET,
} from '../__integration__/helpers.js'
import {invalidTokenCases} from '../__integration__/fake-proconnect.js'

const app = buildApp()
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000
let token
let provider

const postSession = body => request(app)
  .post('/api/session')
  .set('Authorization', `Token ${token}`)
  .send(body)

const deleteSession = headers => request(app)
  .delete('/api/session')
  .set('Authorization', `Token ${token}`)
  .set(headers)

const listFavorites = sessionId => request(app)
  .post('/api/user-preferences/favorites/list')
  .set('Authorization', `Token ${token}`)
  .set(sessionHeader(sessionId))
  .send({})

const login = async () => postSession(await provider.createTokens({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET}))

const countSessions = () => Session.count({where: {sub: SESSION_ROUTE_SUB}})

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

// The verifier accepts these encodings of the same signature: they must not open a second session.
const reencodedSignatureCases = [
  {name: 'padded with ==', reencode: jwt => `${jwt}==`},
  {
    name: 'whose unused last bits are flipped',
    reencode(jwt) {
      const lastIndex = BASE64URL_ALPHABET.indexOf(jwt.at(-1))
      return `${jwt.slice(0, -1)}${BASE64URL_ALPHABET[lastIndex ^ 1]}` // eslint-disable-line no-bitwise
    },
  },
]

beforeAll(async () => {
  await connectStores()
  await purgeFixtures()
  token = useTestToken()
  provider = await useFakeProConnect()
})

beforeEach(() => Session.destroy({where: {sub: SESSION_ROUTE_SUB}}))

afterAll(tearDown)

describe('POST /api/session with ProConnect tokens', () => {
  test('valid tokens get 201 with an opaque session id, only its hash is stored', async () => {
    const before = Date.now()
    const response = await login()

    expect(response.status).toBe(201)
    const {sessionId, expiresAt} = response.body.response
    expect(sessionId).toMatch(/^[\w-]{43}$/)
    expect(new Date(expiresAt).getTime()).toBeGreaterThanOrEqual(before + TWELVE_HOURS_MS)
    expect(new Date(expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + TWELVE_HOURS_MS)

    const rows = await Session.findAll({where: {sub: SESSION_ROUTE_SUB}, raw: true})
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      tokenHash: createHash('sha256').update(sessionId).digest('hex'),
      sub: SESSION_ROUTE_SUB,
      email: `${SESSION_ROUTE_SUB}@example.test`,
      siret: COMMUNE_SIRET,
      givenName: 'Camille',
      usualName: 'Test',
      acr: 'eidas1',
      amr: ['pwd'],
    })
    expect(JSON.stringify(rows[0])).not.toContain(sessionId)
    expect(rows[0].lastSeenAt).toBeInstanceOf(Date)
  })

  test('two logins give two sessions', async () => {
    const first = await login()
    const second = await login()

    expect(first.body.response.sessionId).not.toBe(second.body.response.sessionId)
    expect(await countSessions()).toBe(2)
  })

  test('the same tokens sent twice get 401 the second time, and the first session stays usable', async () => {
    const tokens = await provider.createTokens({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET})
    const first = await postSession(tokens)
    const replay = await postSession(tokens)

    expect(first.status).toBe(201)
    expect(replay.status).toBe(401)
    expect(await countSessions()).toBe(1)
    expect((await listFavorites(first.body.response.sessionId)).status).toBe(200)
  })

  test.each(reencodedSignatureCases)('the same tokens with a signature $name get 401 the second time', async ({reencode}) => {
    const tokens = await provider.createTokens({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET})
    const first = await postSession(tokens)
    const replay = await postSession({...tokens, idToken: reencode(tokens.idToken)})

    expect(first.status).toBe(201)
    expect(replay.status).toBe(401)
    expect(await countSessions()).toBe(1)
  })

  test.each(invalidTokenCases)('$name gets 401 and stores nothing', async ({build}) => {
    const response = await postSession(await build({provider, sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET}))

    expect(response.status).toBe(401)
    expect(await countSessions()).toBe(0)
  })

  test('valid tokens get 500 and store nothing when ProConnect cannot be reached', async () => {
    const tokens = await provider.createTokens({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET})
    const providerUrl = process.env.PROCONNECT_PROVIDER_URL
    // Nothing listens on port 1: an outage of the provider, not invalid tokens.
    process.env.PROCONNECT_PROVIDER_URL = 'http://127.0.0.1:1'
    try {
      expect((await postSession(tokens)).status).toBe(500)
    } finally {
      process.env.PROCONNECT_PROVIDER_URL = providerUrl
    }

    expect(await countSessions()).toBe(0)
  })

  test('a missing userinfo gets 400', async () => {
    const {idToken} = await provider.createTokens({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET})
    const response = await postSession({idToken})

    expect(response.status).toBe(400)
    expect(await countSessions()).toBe(0)
  })
})

describe('POST /api/session with two-factor authentication required', () => {
  const loginWithIdClaims = async claims => postSession({
    idToken: await provider.signIdToken({sub: SESSION_ROUTE_SUB, claims}),
    userinfo: await provider.signUserinfo({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET}),
  })

  beforeEach(() => {
    process.env.PROCONNECT_REQUIRE_MFA = 'true'
  })

  afterEach(() => {
    process.env.PROCONNECT_REQUIRE_MFA = 'false'
  })

  test('an acr without two-factor authentication gets 403 mfa_required, stores nothing and logs only the acr', async () => {
    const logWarn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const response = await loginWithIdClaims({acr: 'eidas1'})

      expect(response.status).toBe(403)
      expect(response.body).toEqual({
        date: expect.any(String),
        status: 'error',
        message: 'Double authentification requise',
        response: {code: 'mfa_required'},
      })
      expect(await countSessions()).toBe(0)
      expect(logWarn.mock.calls).toEqual([['ProConnect login refused: id_token acr eidas1 is not a two-factor level']])
    } finally {
      logWarn.mockRestore()
    }
  })

  test('a two-factor acr gets 201, and acr and amr are stored', async () => {
    const response = await loginWithIdClaims({acr: 'eidas1-mfa', amr: ['pwd', 'mail']})

    expect(response.status).toBe(201)
    const rows = await Session.findAll({where: {sub: SESSION_ROUTE_SUB}, raw: true})
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({acr: 'eidas1-mfa', amr: ['pwd', 'mail']})
  })
})

describe('POST /api/session with claims instead of tokens', () => {
  test('gets 400 and stores nothing', async () => {
    const response = await postSession(buildSessionClaims({sub: SESSION_ROUTE_SUB, siret: COMMUNE_SIRET}))

    expect(response.status).toBe(400)
    expect(await countSessions()).toBe(0)
  })
})

describe('DELETE /api/session', () => {
  test('revokes the session: 204, then the session is refused, and a second DELETE still gets 204', async () => {
    const {sessionId} = (await login()).body.response
    expect((await listFavorites(sessionId)).status).toBe(200)

    expect((await deleteSession(sessionHeader(sessionId))).status).toBe(204)
    expect((await listFavorites(sessionId)).status).toBe(401)
    expect((await deleteSession(sessionHeader(sessionId))).status).toBe(204)
  })

  test('without the session header gets 400', async () => {
    const response = await deleteSession({})
    expect(response.status).toBe(400)
  })
})
