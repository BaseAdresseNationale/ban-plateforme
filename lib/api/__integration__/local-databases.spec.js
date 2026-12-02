import {assertLocalDatabases} from './local-databases.js'

const localStack = {POSTGRES_URL: 'db-postgres', MONGODB_URL: 'mongodb://db-mongo', CLOUD_ENV: 'false'}

describe('assertLocalDatabases', () => {
  test('accepts the databases of the local Docker stack and of .env.sample', () => {
    expect(() => assertLocalDatabases(localStack)).not.toThrow()
    expect(() => assertLocalDatabases({POSTGRES_URL: 'localhost', MONGODB_URL: 'mongodb://127.0.0.1:27017'})).not.toThrow()
  })

  test.each([
    ['a remote Postgres host', {...localStack, POSTGRES_URL: 'ban-db.example.net'}],
    ['a remote MongoDB host', {...localStack, MONGODB_URL: 'mongodb+srv://user:secret@cluster.example.net/ban'}],
    ['an unreadable MongoDB URL', {...localStack, MONGODB_URL: 'not a url'}],
    ['missing database settings', {}],
    ['CLOUD_ENV=true', {...localStack, CLOUD_ENV: 'true'}],
    ['NODE_ENV=production', {...localStack, NODE_ENV: 'production'}],
  ])('refuses %s', (_case, env) => {
    expect(() => assertLocalDatabases(env)).toThrow('Integration tests only run against the local Docker stack')
  })
})
