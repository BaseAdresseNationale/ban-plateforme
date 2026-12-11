import { spawnSync } from 'node:child_process'

import { expect, it } from 'vitest'

it('imports merger without opening a network connection or loading runtime configuration', () => {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `
    import net from 'node:net'
    net.Server.prototype.listen = () => { throw new Error('Unexpected listen') }
    net.Socket.prototype.connect = () => { throw new Error('Unexpected connection') }
    await import('./src/index.ts')
    console.log('IMPORT_OK')
  `,
    ],
    {
      cwd: new URL('..', import.meta.url),
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      timeout: 10000,
    },
  )
  expect(run.status, run.stderr).toBe(0)
  expect(run.stdout).toContain('IMPORT_OK')
})
