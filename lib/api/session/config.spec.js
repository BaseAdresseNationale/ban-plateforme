import {getSessionAbsoluteDurationMs, getSessionIdleDurationMs, getSessionRetentionDurationMs} from './config.js'

const DURATION_GETTERS = [
  {name: 'BAN_SESSION_ABSOLUTE_DURATION', get: getSessionAbsoluteDurationMs, defaultMs: 12 * 60 * 60 * 1000},
  {name: 'BAN_SESSION_IDLE_DURATION', get: getSessionIdleDurationMs, defaultMs: 2 * 60 * 60 * 1000},
  {name: 'BAN_SESSION_RETENTION_DURATION', get: getSessionRetentionDurationMs, defaultMs: 30 * 24 * 60 * 60 * 1000},
]

const withEnv = ({name, value}, fn) => {
  const previous = process.env[name]
  process.env[name] = value
  try {
    return fn()
  } finally {
    if (previous === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = previous
    }
  }
}

describe.each(DURATION_GETTERS)('$name', ({name, get, defaultMs}) => {
  test('an empty value gives the default', () => {
    expect(withEnv({name, value: ''}, get)).toBe(defaultMs)
  })

  test('a positive duration is read', () => {
    expect(withEnv({name, value: '90m'}, get)).toBe(90 * 60 * 1000)
  })

  test.each(['-30d', '0', 'thirty days'])('"%s" is refused', value => {
    expect(() => withEnv({name, value}, get)).toThrow(name)
  })
})
