import { spawnSync } from 'node:child_process'

import { expect, it } from 'vitest'

it('imports the canonical writer entrypoint without environment, pools or network startup', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `import net from 'node:net';net.Socket.prototype.connect=()=>{throw new Error('Unexpected connection')};net.Server.prototype.listen=()=>{throw new Error('Unexpected listener')};await import('./src/index.ts');console.log('IMPORT_OK')`,
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10_000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})
