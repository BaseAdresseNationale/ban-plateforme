import { spawnSync } from 'node:child_process'

import { expect, it } from 'vitest'

it('imports API entry, app and lookup modules without environment, database connections or listener', () => {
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
    net.Socket.prototype.connect = () => { throw new Error('Unexpected connect') }
    for (const file of ['index','app','config','lookup/routes','lookup/repository','lookup/payload']) await import('./src/' + file + '.ts')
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
