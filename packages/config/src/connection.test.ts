import { expect, it } from 'vitest'

import { readMongoEnvironment, readRabbitEnvironment } from './connection.js'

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
