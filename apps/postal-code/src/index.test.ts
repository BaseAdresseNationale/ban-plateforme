import { spawnSync } from 'node:child_process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createPostalShutdown } from './index.js'

describe('postal entry point', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each(['finished', 'blocked', 'rejected'])('bounds shutdown with a %s pool', async (state) => {
    vi.useFakeTimers()
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const close = vi.fn((done: () => void) => done())
    const closeAllConnections = vi.fn()
    const end = vi.fn(async () => {
      if (state === 'blocked') await new Promise(() => {})
      if (state === 'rejected') throw new Error('private connection detail')
    })
    const stop = createPostalShutdown({ close, closeAllConnections }, { end })
    stop()
    stop()
    expect(close).toHaveBeenCalledOnce()
    expect(closeAllConnections).toHaveBeenCalledOnce()
    expect(end).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(4999)
    if (state !== 'rejected') expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    if (state === 'finished') {
      expect(exit).not.toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } else {
      expect(exit).toHaveBeenCalledExactlyOnceWith(1)
      expect(error).toHaveBeenCalledOnce()
      expect(JSON.stringify(error.mock.calls)).not.toContain('private connection detail')
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('imports all modules without configuration, listeners or service connections', () => {
    const cwd = import.meta.dirname
    const code = `
      import net from 'node:net'
      import { pathToFileURL } from 'node:url'
      net.Server.prototype.listen = () => { throw new Error('Unexpected listen') }
      net.Socket.prototype.connect = () => { throw new Error('Unexpected connection') }
      for (const file of [
        'administration', 'admin-routes',
        'app', 'auth', 'config', 'lookup', 'repository',
        'reference-writer', 'reference-import', 'import-cli',
        'enrichment', 'consumer', 'rabbitmq.config', 'worker',
        'index',
      ]) {
        await import(pathToFileURL(process.cwd() + '/' + file + '.ts').href)
      }
      console.log('IMPORT_OK')
    `
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '' }
    for (const name of ['PG_URL', 'POSTAL_CODE_ADMIN_TOKEN', 'POSTAL_CODE_PORT']) delete env[name]
    const args = ['--import', 'tsx', '--input-type=module', '--eval', code]
    const run = spawnSync(process.execPath, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 10000,
    })
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain('IMPORT_OK')
  })
})
