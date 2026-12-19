import { expect, it } from 'vitest'

import { statusConfiguration } from './status-config.js'

const environment = {
  BAN_REPORT_LOOKUP_MONGO_URI: 'mongodb://127.0.0.1:1',
  BAN_REPORT_LOOKUP_MONGO_DB: 'lookup_test',
  API_DEPOT_URL: 'http://depot.invalid',
}
it('keeps status dependencies optional for collection but requires an explicit complete configuration', () => {
  expect(statusConfiguration({})).toBeUndefined()
  expect(
    statusConfiguration({
      BAN_REPORT_LOOKUP_MONGO_URI: '',
      BAN_REPORT_LOOKUP_MONGO_DB: '',
      API_DEPOT_URL: '',
    }),
  ).toBeUndefined()
  expect(statusConfiguration(environment)).toEqual({
    mongoUri: environment.BAN_REPORT_LOOKUP_MONGO_URI,
    mongoDb: 'lookup_test',
    depotUrl: 'http://depot.invalid',
  })
  for (const patch of [
    { API_DEPOT_URL: undefined },
    { BAN_REPORT_LOOKUP_MONGO_DB: '' },
    { BAN_REPORT_LOOKUP_MONGO_DB: '../private' },
    { BAN_REPORT_LOOKUP_MONGO_URI: 'https://credential.invalid' },
  ])
    expect(() => statusConfiguration({ ...environment, ...patch })).toThrow(
      'Invalid commune status configuration',
    )
})
