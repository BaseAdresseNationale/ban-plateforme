import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('../', import.meta.url))
const env = {
  ...process.env,
  NODE_OPTIONS: '',
  PG_URL: 'postgresql://127.0.0.1:1/ban_runtime_smoke?schema=ban',
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: directory, env, stdio: 'inherit' })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Generate once before Node starts concurrent test files; no database connection is needed.
run('pnpm', ['exec', 'prisma', 'generate', '--config', 'tests/prisma.config.ts'])
run(process.execPath, [
  '--test',
  ...process.argv.slice(2),
  'tests/check-postgis.test.mjs',
  'tests/migrations.test.mjs',
  'tests/diff-metadata.test.mjs',
  'tests/runtime.test.mjs',
  'tests/nullish-diff.test.mjs',
  'tests/type-contracts.test.mjs',
])
