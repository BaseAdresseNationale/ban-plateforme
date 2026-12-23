import type { BigIntStats } from 'node:fs'
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'

import { postalDatabaseUrl } from './config.js'
import { importPostalReferences } from './reference-import.js'
import type { ReferenceClient, ReferencePool } from './reference-writer.js'
import { PostalReferenceError } from './reference-writer.js'

const usage = `Usage: pnpm --filter @ban/postal-code run import:references
  --datanova <local.csv> --areas <local.geojson> --source-srid <2154|4326>
  --expect-database <database> [--delimiter <;|,>] [--apply]
PG_URL must explicitly select the expected database and user. No .env is loaded.
Default: validate both files in temporary tables and roll back. --apply replaces both references.
`

class ArgumentsError extends Error {}

export function parseImportArguments(argv: readonly string[]) {
  const args = argv[0] === '--' ? argv.slice(1) : argv
  if (args.length === 1 && args[0] === '--help') return { help: true as const }
  const values = new Map<string, string>()
  let apply = false
  const allowed = ['--datanova', '--areas', '--source-srid', '--expect-database', '--delimiter']
  if (args.length > 12) throw new ArgumentsError('Too many import arguments')
  for (let index = 0; index < args.length; index++) {
    const key = args[index]
    if (key === '--apply') {
      if (apply) throw new ArgumentsError('Duplicate import option')
      apply = true
    } else {
      if (!allowed.includes(key) || values.has(key)) {
        throw new ArgumentsError('Unknown or duplicate import option')
      }
      const value = args[++index]
      if (
        !value ||
        value.startsWith('--') ||
        value.length > 16_384 ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuser explicitement les caractères de contrôle dans les données entrantes.
        /[\u0000\r\n]/u.test(value)
      ) {
        throw new ArgumentsError('Missing or invalid import option value')
      }
      values.set(key, value)
    }
  }
  const datanova = values.get('--datanova')
  const areas = values.get('--areas')
  const srid = values.get('--source-srid')
  const database = values.get('--expect-database')
  if (!datanova || !areas || !srid || !database) {
    throw new ArgumentsError('Missing required import options')
  }
  const delimiter = values.get('--delimiter') ?? ';'
  if ((srid !== '2154' && srid !== '4326') || (delimiter !== ';' && delimiter !== ',')) {
    throw new ArgumentsError('Unsupported source projection or CSV delimiter')
  }
  if ([datanova, areas].some((value) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value))) {
    throw new ArgumentsError('Local input files are required')
  }
  return {
    help: false as const,
    datanova,
    areas,
    apply,
    sourceSrid: Number(srid) as 2154 | 4326,
    delimiter: delimiter as ';' | ',',
    database,
  }
}

interface RuntimePool extends ReferencePool {
  end(): Promise<void>
}

interface CommandDependencies {
  loadPool?: (url: string) => Promise<RuntimePool>
  importReferences?: typeof importPostalReferences
  signal?: AbortSignal
}

interface OpenedSource {
  handle: FileHandle
  before: BigIntStats
  stream: Readable
}

async function openSource(filename: string): Promise<OpenedSource> {
  let handle: FileHandle | undefined
  try {
    handle = await open(
      path.resolve(filename),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.size <= 0n || before.size > 8_000_000_000n) {
      throw new ArgumentsError('Input must be a nonempty bounded regular file')
    }
    const owned = handle
    const stream = Readable.from(
      (async function* () {
        let total = 0n
        for (;;) {
          const buffer = Buffer.allocUnsafe(64 * 1024)
          const { bytesRead } = await owned.read(buffer, 0, buffer.length, null)
          if (!bytesRead) break
          total += BigInt(bytesRead)
          yield buffer.subarray(0, bytesRead)
        }
        const after = await owned.stat({ bigint: true })
        if (
          total !== before.size ||
          ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(
            (key) => before[key as keyof BigIntStats] !== after[key as keyof BigIntStats],
          )
        ) {
          throw new PostalReferenceError('invalid-reference', 'Postal source changed during import')
        }
      })(),
      { objectMode: false, highWaterMark: 64 * 1024 },
    )
    return { handle, before, stream }
  } catch {
    await handle?.close()
    throw new ArgumentsError('Unable to open bounded regular input files; symlinks are refused')
  }
}

function databaseIdentity(value: string | undefined, expected: string) {
  try {
    if (value === undefined) throw new Error('Invalid destination')
    const url = postalDatabaseUrl(value)
    const database = decodeURIComponent(url.pathname.slice(1))
    const user = decodeURIComponent(url.username) || url.searchParams.get('user')
    if (
      !user ||
      !database ||
      database !== expected ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuser explicitement les caractères de contrôle dans les données entrantes.
      /[\u0000\r\n]/u.test(database + user)
    ) {
      throw new Error('Invalid destination')
    }
    return { database, user, url: value }
  } catch {
    throw new ArgumentsError('PG_URL must match the expected database and explicitly name its user')
  }
}

async function loadRuntimePool(url: string): Promise<RuntimePool> {
  if (process.env.PG_URL !== url) {
    throw new ArgumentsError('PG_URL does not match runtime configuration')
  }
  const { pool } = await import('@ban/prisma-client')
  if (pool.options.connectionString !== url) {
    throw new ArgumentsError('Shared pool destination mismatch')
  }
  pool.options.connectionTimeoutMillis ??= 5000
  return pool
}

// Une acquisition pg déjà lancée peut aboutir après le signal. Restituer ce client sans requête.
async function acquire(pool: ReferencePool, signal?: AbortSignal) {
  if (!signal) return pool.connect()
  signal.throwIfAborted()
  return new Promise<ReferenceClient>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    pool.connect().then(
      (client) => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) client.release()
        else resolve(client)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

/** Injectable handler; main alone loads runtime dependencies and prints sanitized output. */
export async function runImportCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  dependencies: CommandDependencies = {},
) {
  const opened: OpenedSource[] = []
  let pool: RuntimePool | undefined
  let exitCode = 0
  let report: Record<string, unknown> = {}
  try {
    const options = parseImportArguments(argv)
    if (options.help) return { exitCode: 0, output: usage }
    dependencies.signal?.throwIfAborted()
    const identity = databaseIdentity(env.PG_URL, options.database)
    opened.push(await openSource(options.datanova))
    opened.push(await openSource(options.areas))
    if (
      opened[0].before.dev === opened[1].before.dev &&
      opened[0].before.ino === opened[1].before.ino
    ) {
      throw new ArgumentsError('Two distinct input files are required')
    }
    pool = await (dependencies.loadPool ?? loadRuntimePool)(identity.url)
    const runtime = pool
    const checkedPool: ReferencePool = {
      async connect() {
        const { signal } = dependencies
        const client = await acquire(runtime, signal)
        let cancel!: () => void
        const interrupted = new Promise<never>((_, reject) => {
          cancel = () => reject(new Error('Destination check interrupted'))
        })
        const deadline = setTimeout(cancel, 5000)
        try {
          signal?.throwIfAborted()
          signal?.addEventListener('abort', cancel, { once: true })
          const {
            rows: [actual],
          } = await Promise.race([
            client.query('SELECT current_database() AS database, current_user AS role'),
            interrupted,
          ])
          signal?.throwIfAborted()
          if (actual?.database !== identity.database || actual.role !== identity.user) {
            throw new Error('Destination mismatch')
          }
          return client
        } catch {
          // Écarter le client pg ferme aussi sa connexion si le SELECT est encore en cours.
          client.release(new Error('Discard unverified reference destination'))
          throw new PostalReferenceError('storage', 'PostgreSQL destination verification failed')
        } finally {
          clearTimeout(deadline)
          signal?.removeEventListener('abort', cancel)
        }
      },
    }
    const published = await (dependencies.importReferences ?? importPostalReferences)(
      checkedPool,
      {
        datanova: opened[0].stream,
        areas: opened[1].stream,
        sourceSrid: options.sourceSrid,
        delimiter: options.delimiter,
      },
      { apply: options.apply, signal: dependencies.signal },
    )
    report = { status: 'success', ...published }
  } catch (error) {
    const failure = importFailure(error, dependencies.signal)
    exitCode = failure.exitCode
    report = failure.report
  } finally {
    for (const input of opened) input.stream.destroy()
    const cleanup = await Promise.allSettled([
      ...opened.map((input) => input.handle.close()),
      ...(pool ? [pool.end()] : []),
    ])
    if (cleanup.some((item) => item.status === 'rejected')) {
      if (exitCode !== 0) report.cleanupFailed = true
      else {
        exitCode = 1
        report = {
          status: 'error',
          kind: 'cleanup',
          message: 'Import completed but resource cleanup failed',
          applied: report.applied,
        }
      }
    }
  }
  return { exitCode, output: `${JSON.stringify(report)}\n` }
}

function importFailure(error: unknown, signal?: AbortSignal) {
  function failure(exitCode: number, kind: string, message: string, interrupted?: boolean) {
    return { exitCode, report: { status: 'error', kind, message, interrupted } }
  }
  if (error instanceof PostalReferenceError && error.kind === 'publication-unknown') {
    return failure(3, error.kind, error.message, signal?.aborted || undefined)
  }
  if (signal?.aborted)
    return failure(
      signal.reason === 'SIGTERM' ? 143 : 130,
      'interrupted',
      'Postal import interrupted',
    )
  if (error instanceof ArgumentsError) return failure(2, 'arguments', error.message)
  if (error instanceof PostalReferenceError)
    return failure(error.kind === 'invalid-reference' ? 2 : 1, error.kind, error.message)
  return failure(1, 'storage', 'Postal import failed')
}

async function main() {
  const controller = new AbortController()
  const interrupt = () => controller.abort('SIGINT')
  const terminate = () => controller.abort('SIGTERM')
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  try {
    const result = await runImportCommand(process.argv.slice(2), process.env, {
      signal: controller.signal,
    })
    const output = result.exitCode === 0 ? process.stdout : process.stderr
    output.write(result.output)
    process.exitCode = result.exitCode
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', terminate)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main().catch(() => {
    console.error('Postal import failed')
    process.exitCode = 1
  })
}
