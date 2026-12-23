/** Opt-in test harness only; no Docker, database or broker access at import time. */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { MongoClient } from 'mongodb'

export const createLookupTestResources = () => {
  const token = randomBytes(6).toString('hex'),
    prefix = `lookup-writer-${token}`
  const resources: { id: string; name: string; image: string; mount: string; cleaned?: boolean }[] =
    []
  const journal = join(process.cwd(), 'working', `${prefix}.resources.json`)
  const docker = (...args: string[]) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  const save = () => {
    mkdirSync(join(process.cwd(), 'working'), { recursive: true })
    writeFileSync(journal, JSON.stringify({ token, resources }, null, 2))
  }
  const inspect = (resource: (typeof resources)[number]) => {
    const [state] = JSON.parse(docker('inspect', resource.id))
    if (
      state.Id !== resource.id ||
      state.Name !== `/${resource.name}` ||
      state.Config.Image !== resource.image ||
      state.Config.Labels['ban.lookup.test'] !== token ||
      !Object.hasOwn(state.HostConfig.Tmpfs, resource.mount) ||
      (resource.image === 'mongo:6' && !Object.hasOwn(state.HostConfig.Tmpfs, '/data/configdb')) ||
      state.Mounts.some((mount: { Type: string }) => mount.Type === 'volume')
    )
      throw new Error('Disposable lookup resource identity mismatch')
    return state
  }
  const launch = (
    kind: 'mongo' | 'rabbit',
    image: string,
    mount: string,
    port: string,
    environment: string[] = [],
  ) => {
    const [context] = JSON.parse(docker('context', 'inspect'))
    const endpoint = process.env.DOCKER_HOST ?? context.Endpoints.docker.Host
    if (!endpoint.startsWith('unix://'))
      throw new Error('Lookup integration requires a local Docker daemon')
    docker('image', 'inspect', image)
    const name = `${prefix}-${kind}`
    const id = docker(
      'create',
      '--pull=never',
      '--name',
      name,
      '--label',
      `ban.lookup.test=${token}`,
      '--tmpfs',
      mount,
      ...(kind === 'mongo' ? ['--tmpfs', '/data/configdb'] : []),
      '--publish',
      `127.0.0.1::${port}`,
      ...environment.flatMap((value) => ['--env', value]),
      image,
    )
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid disposable container ID')
    const resource = { id, name, image, mount }
    resources.push(resource)
    save()
    inspect(resource)
    docker('start', id)
    const ports = inspect(resource).NetworkSettings.Ports[`${port}/tcp`]
    if (ports.length !== 1 || ports[0].HostIp !== '127.0.0.1')
      throw new Error('Lookup resource is not loopback-bound')
    return { resource, port: Number(ports[0].HostPort) }
  }
  let client: MongoClient | undefined
  return {
    token,
    journal,
    async mongo() {
      const { resource, port } = launch('mongo', 'mongo:6', '/data/db', '27017')
      const connection = new MongoClient(
        `mongodb://127.0.0.1:${port}/?directConnection=true&serverSelectionTimeoutMS=500`,
        { readPreference: 'primary', writeConcern: { w: 'majority' } },
      )
      client = connection
      for (let attempt = 0; attempt < 80; attempt++) {
        inspect(resource)
        try {
          await connection.connect()
          await connection.db('admin').command({ ping: 1 })
          return connection
        } catch {
          await delay(100)
        }
      }
      throw new Error('Disposable Mongo did not become ready')
    },
    async rabbit() {
      const vhost = `lookup_${token}`,
        user = 'lookup_test',
        password = 'synthetic-only'
      const { resource, port } = launch(
        'rabbit',
        'rabbitmq:3.13-management',
        '/var/lib/rabbitmq',
        '5672',
        [
          `RABBITMQ_DEFAULT_USER=${user}`,
          `RABBITMQ_DEFAULT_PASS=${password}`,
          `RABBITMQ_DEFAULT_VHOST=${vhost}`,
        ],
      )
      for (let attempt = 0; attempt < 120; attempt++) {
        inspect(resource)
        if (docker('logs', resource.id).includes('Server startup complete'))
          return { protocol: 'amqp' as const, hostname: '127.0.0.1', port, user, password, vhost }
        await delay(100)
      }
      throw new Error('Disposable RabbitMQ did not become ready')
    },
    async cleanup() {
      const failures: unknown[] = []
      try {
        await client?.close()
      } catch (error) {
        failures.push(error)
      }
      for (const resource of [...resources].reverse()) {
        if (resource.cleaned) continue
        try {
          inspect(resource)
          docker('rm', '--force', '--volumes', resource.id)
          resource.cleaned = true
          save()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Lookup test cleanup incomplete')
    },
  }
}
