import { expect, it } from 'vitest'

import { readMongoEnvironment, readRabbitEnvironment } from './connection.js'

it('respects explicit URI destinations and rejects conflicting single server settings', () => {
  const env = { MONGO_DB: 'lookup' }
  const uri = 'mongodb://127.0.0.1:27018/lookup'
  expect(readMongoEnvironment({ ...env, MONGO_URI: uri })).toEqual({ db: 'lookup', url: uri })
  for (const extra of [{ MONGO_HOST: 'localhost' }, { MONGO_PORT: '27017' }])
    expect(() => readMongoEnvironment({ ...env, MONGO_URI: uri, ...extra })).toThrow(
      'configuration',
    )
  for (const MONGO_HOST of ['::1', '[::1]'])
    expect(readMongoEnvironment({ ...env, MONGO_HOST, MONGO_PORT: '27017' }).url).toBe(
      'mongodb://[::1]:27017',
    )
  for (const MONGO_URI of [
    'mongodb+srv://db.invalid',
    'mongodb://one.invalid:27017,two.invalid:27017/',
  ])
    expect(
      readMongoEnvironment({ ...env, MONGO_URI, MONGO_HOST: 'localhost', MONGO_PORT: '1' }).url,
    ).toBe(MONGO_URI)
})

it('validates explicit runtime destinations without exposing credentials', () => {
  expect(() => readMongoEnvironment({})).toThrow('configuration')
  expect(() => readRabbitEnvironment({})).toThrow('configuration')
  expect(() =>
    readMongoEnvironment({ MONGO_HOST: '127.0.0.1', MONGO_PORT: '0', MONGO_DB: 'synthetic' }),
  ).toThrow('port')
  expect(
    readMongoEnvironment({ MONGO_HOST: '127.0.0.1', MONGO_PORT: '27017', MONGO_DB: 'synthetic' }),
  ).toEqual({ db: 'synthetic', url: 'mongodb://127.0.0.1:27017' })
  expect(
    readRabbitEnvironment({
      RABBITMQ_HOST: '127.0.0.1',
      RABBITMQ_PORT: '5672',
      RABBITMQ_USER: 'synthetic',
      RABBITMQ_PASSWORD: 'synthetic-only',
    }).vhost,
  ).toBe('/')
})
