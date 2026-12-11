import {startFakeProConnect, invalidTokenCases} from '../__integration__/fake-proconnect.js'
import {MFA_ACR_VALUES} from './config.js'
import {MfaRequiredError, ProConnectVerificationError, verifyProConnectTokens} from './proconnect.js'

const SUB = 'unit-test-sub'
const SIRET = '21600627000017'
const ENV_NAMES = ['PROCONNECT_PROVIDER_URL', 'PROCONNECT_CLIENT_ID', 'PROCONNECT_REQUIRE_MFA']
const previousEnv = {}
let provider

const tokensWithIdClaims = async ({claims, signingKey}) => ({
  idToken: await provider.signIdToken({sub: SUB, claims, signingKey}),
  userinfo: await provider.signUserinfo({sub: SUB, siret: SIRET}),
})

beforeAll(async () => {
  provider = await startFakeProConnect()
  for (const name of ENV_NAMES) {
    previousEnv[name] = process.env[name]
  }

  process.env.PROCONNECT_PROVIDER_URL = provider.url
  process.env.PROCONNECT_CLIENT_ID = provider.clientId
})

afterAll(async () => {
  for (const name of ENV_NAMES) {
    if (previousEnv[name] === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = previousEnv[name]
    }
  }

  await provider.close()
})

describe('verifyProConnectTokens', () => {
  beforeEach(() => {
    process.env.PROCONNECT_REQUIRE_MFA = 'false'
  })

  test('valid tokens give the identity', async () => {
    const identity = await verifyProConnectTokens(await provider.createTokens({sub: SUB, siret: SIRET}))

    expect(identity).toMatchObject({
      sub: SUB,
      email: `${SUB}@example.test`,
      siret: SIRET,
      givenName: 'Camille',
      usualName: 'Test',
      acr: 'eidas1',
      amr: ['pwd'],
      aud: provider.clientId,
      iss: provider.url,
    })
  })

  test('an acr without two-factor authentication is accepted while the switch is off', async () => {
    const identity = await verifyProConnectTokens(await tokensWithIdClaims({claims: {acr: 'eidas1'}}))

    expect(identity.acr).toBe('eidas1')
  })

  test.each(invalidTokenCases)('$name is refused', async ({build}) => {
    const tokens = await build({provider, sub: SUB, siret: SIRET})

    await expect(verifyProConnectTokens(tokens)).rejects.toBeInstanceOf(ProConnectVerificationError)
  })
})

describe('verifyProConnectTokens with two-factor authentication required', () => {
  beforeEach(() => {
    process.env.PROCONNECT_REQUIRE_MFA = 'true'
  })

  test.each(MFA_ACR_VALUES)('acr %s is accepted', async acr => {
    const identity = await verifyProConnectTokens(await tokensWithIdClaims({claims: {acr}}))

    expect(identity.acr).toBe(acr)
  })

  test.each([
    {name: 'an acr without two-factor authentication', claims: {acr: 'eidas1'}, reportedAcr: 'eidas1'},
    {name: 'an id_token without acr', claims: {acr: undefined}, reportedAcr: 'absent'},
  ])('$name is refused, and the error names the acr received', async ({claims, reportedAcr}) => {
    const verification = verifyProConnectTokens(await tokensWithIdClaims({claims}))

    await expect(verification).rejects.toBeInstanceOf(MfaRequiredError)
    await expect(verification).rejects.toThrow(`id_token acr ${reportedAcr} is not a two-factor level`)
  })

  test('a forged id_token with a two-factor acr stays an invalid token', async () => {
    const tokens = await tokensWithIdClaims({claims: {acr: 'eidas1-mfa'}, signingKey: provider.foreignKey})

    await expect(verifyProConnectTokens(tokens)).rejects.toBeInstanceOf(ProConnectVerificationError)
  })
})
