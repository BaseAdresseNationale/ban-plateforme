// Pins the session settings to their defaults whatever the .env says: dotenv never overrides a variable already set, even empty.
const SESSION_ENV_NAMES = [
  'BAN_SESSION_LEGACY_MODE_ENABLED',
  'BAN_SESSION_ABSOLUTE_DURATION',
  'BAN_SESSION_IDLE_DURATION',
  'BAN_SESSION_RETENTION_DURATION',
]

for (const name of SESSION_ENV_NAMES) {
  process.env[name] = ''
}
