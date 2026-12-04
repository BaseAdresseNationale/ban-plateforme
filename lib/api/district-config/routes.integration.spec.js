import request from 'supertest'
import {
  buildApp,
  connectStores,
  useTestToken,
  insertDistrictFixtures,
  deleteDistrictConfig,
  setDistrictConfig,
  purgeFixtures,
  tearDown,
  TEST_DISTRICT_ID,
} from '../__integration__/helpers.js'

const app = buildApp()
const INITIAL_CONFIG = {certificateIssuerDetails: 'Mairie de test'}
let serviceToken

const getConfig = token => request(app)
  .get(`/api/district-config/${TEST_DISTRICT_ID}`)
  .set('Authorization', `Token ${token}`)

const patchConfig = token => request(app)
  .patch(`/api/district-config/${TEST_DISTRICT_ID}`)
  .set('Authorization', `Token ${token}`)
  .send({certificateIssuerDetails: 'Mairie modifiée'})

beforeAll(async () => {
  await connectStores()
  await purgeFixtures()
  serviceToken = useTestToken()
  await insertDistrictFixtures()
})

afterEach(deleteDistrictConfig)

afterAll(tearDown)

describe('/api/district-config/:districtId', () => {
  test('PATCH no longer exists: 404 and the config is unchanged', async () => {
    await setDistrictConfig(INITIAL_CONFIG)

    const response = await patchConfig(serviceToken)

    expect(response.status).toBe(404)
    expect((await getConfig(serviceToken)).body.response.config).toEqual(INITIAL_CONFIG)
  })

  test('GET with the service token gets 200', async () => {
    await setDistrictConfig(INITIAL_CONFIG)

    const response = await getConfig(serviceToken)

    expect(response.status).toBe(200)
    expect(response.body.response.config).toEqual(INITIAL_CONFIG)
  })
})
