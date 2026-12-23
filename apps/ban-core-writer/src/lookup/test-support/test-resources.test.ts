import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLookupTestResources } from './test-resources.js'

const mocks = vi.hoisted(() => ({ docker: vi.fn(), save: vi.fn() }))
vi.mock('node:child_process', () => ({ execFileSync: mocks.docker }))
vi.mock('node:fs', () => ({ mkdirSync: vi.fn(), writeFileSync: mocks.save }))
vi.mock('mongodb', () => ({
  MongoClient: class {
    async connect() {}
    async close() {}
    db() {
      return { command: async () => ({ ok: 1 }) }
    }
  },
}))

const mongo = 'a'.repeat(64)
const rabbit = 'b'.repeat(64)
const removed: string[] = []
const states = new Map<string, { Config: { Labels: Record<string, string> } }>()
let failStart = false
afterEach(() => vi.unstubAllEnvs())
beforeEach(() => {
  vi.stubEnv('DOCKER_HOST', 'unix:///synthetic')
  removed.length = 0
  states.clear()
  failStart = false
  mocks.save.mockReset()
  mocks.docker.mockImplementation((_binary: string, args: string[]) => {
    const id = args.at(-1) ?? ''
    switch (args[0]) {
      case 'context':
        return '[{}]'
      case 'image':
        return '[]'
      case 'create':
      case 'run': {
        const key = id === 'mongo:6' ? mongo : rabbit
        const token = args[args.indexOf('--label') + 1].split('=')[1]
        const state = {
          Id: key,
          Name: `/${args[args.indexOf('--name') + 1]}`,
          Config: { Image: id, Labels: { 'ban.lookup.test': token } },
          HostConfig: { Tmpfs: { '/data/db': '', '/data/configdb': '', '/var/lib/rabbitmq': '' } },
          Mounts: [],
          NetworkSettings: {
            Ports: {
              [key === mongo ? '27017/tcp' : '5672/tcp']: [{ HostIp: '127.0.0.1', HostPort: '1' }],
            },
          },
        }
        states.set(key, state)
        if (args[0] === 'run' && failStart) throw new Error('start failed')
        return key
      }
      case 'start':
        if (failStart) throw new Error('start failed')
        return id
      case 'inspect':
        return JSON.stringify([states.get(id)])
      case 'logs':
        return 'Server startup complete'
      case 'rm':
        removed.push(id)
        return id
      default:
        throw new Error('Unexpected Docker command')
    }
  })
})

it('tracks a created container before startup can fail', async () => {
  const resources = createLookupTestResources()
  failStart = true
  await expect(resources.rabbit()).rejects.toThrow('start failed')
  await resources.cleanup()
  expect(removed).toEqual([rabbit])
  expect(mocks.save.mock.calls[0][1]).toContain(rabbit)
})

it('continues cleanup after persistent journal failures and skips cleaned resources', async () => {
  const resources = createLookupTestResources()
  await resources.mongo()
  mocks.save.mockImplementation(() => {
    throw new Error('journal failed')
  })
  await expect(resources.rabbit()).rejects.toThrow('journal failed')
  await expect(resources.cleanup()).rejects.toThrow(AggregateError)
  expect(removed).toEqual([rabbit, mongo])
  mocks.save.mockReset()
  await resources.cleanup()
  expect(removed).toEqual([rabbit, mongo])
})

it('refuses a changed identity and still removes its other verified container', async () => {
  const resources = createLookupTestResources()
  await resources.mongo()
  await resources.rabbit()
  const state = states.get(rabbit)
  if (!state) throw new Error('Missing synthetic RabbitMQ')
  state.Config.Labels['ban.lookup.test'] = 'another-run'
  await expect(resources.cleanup()).rejects.toThrow(AggregateError)
  expect(removed).toEqual([mongo])
})
