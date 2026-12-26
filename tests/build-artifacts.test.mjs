import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const repository = fileURLToPath(new URL('../', import.meta.url))
const env = {
  ...process.env,
  CI: 'true',
  NODE_OPTIONS: '',
  PG_URL: 'postgresql://127.0.0.1:1/ban_artifact_smoke?schema=ban',
}

function run(command, args, { failure = false, ...options } = {}) {
  const result = spawnSync(command, args, {
    cwd: repository,
    env,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  })
  assert.ifError(result.error)
  if (!failure) assert.equal(result.status, 0, result.stderr || result.stdout)
  return result
}

async function deployProductionPackage(t, project) {
  const output = await mkdtemp(path.join(os.tmpdir(), 'ban-artifact-deploy-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  const target = path.join(output, 'deploy')
  run('pnpm', ['deploy', '--filter', project, '--prod', '--legacy', target])
  return target
}

function productionEntries(entries) {
  return entries.filter(
    (entry) =>
      /\.(test|spec)\./.test(entry) ||
      /\/(src|test|tests|__tests__|fixtures|generated|documentation|docs|schema-docs)\//.test(
        entry,
      ) ||
      /\/(AGENTS\.md|tsconfig[^/]*\.json)$/.test(entry),
  )
}

test('production rebuilds remove stale tests while test type errors remain blocking', async (t) => {
  const application = path.join(repository, 'apps/ban-core-api')
  const probe = path.join(application, `src/artifact-type-probe-${process.pid}.test.ts`)
  const stale = path.join(application, 'dist/obsolete-artifact-probe.test.js')
  await writeFile(probe, "export const deliberatelyInvalid: number = 'synthetic type error'\n", {
    flag: 'wx',
  })
  t.after(() => rm(probe, { force: true }))
  await mkdir(path.dirname(stale), { recursive: true })
  await writeFile(stale, 'stale compiled test')

  const checked = run('pnpm', ['--filter', '@ban/ban-core-api', 'typecheck'], {
    failure: true,
  })
  assert.notEqual(checked.status, 0)
  assert.match(checked.stdout + checked.stderr, /artifact-type-probe-/)
  assert.match(checked.stdout + checked.stderr, /TS2322/)

  run('pnpm', ['--filter', '@ban/ban-core-api', 'build'])
  await assert.rejects(readFile(stale), { code: 'ENOENT' })
  await assert.rejects(
    readFile(path.join(application, 'dist', path.basename(probe).replace(/\.ts$/, '.js'))),
    { code: 'ENOENT' },
  )
  assert.ok((await readFile(path.join(application, 'dist/index.js'), 'utf8')).length)
})

test('actual workspace archives exclude development content and preserve Prisma operations', async (t) => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'ban-artifact-pack-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  // Documentation generation may precede packaging in a developer checkout.
  run('pnpm', ['--filter', '@ban/ban-core-api', 'docs:build'])
  run('pnpm', ['--filter', '@ban/ban-core-exporter', 'docs:build'])

  const projects = []
  for (const category of ['apps', 'packages']) {
    for (const component of await readdir(path.join(repository, category))) {
      const directory = path.join(repository, category, component)
      try {
        const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'))
        projects.push({ category, component, manifest })
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      }
    }
  }
  const privatePackages = new Set(
    projects.filter(({ manifest }) => manifest.private).map(({ manifest }) => manifest.name),
  )
  for (const { category, component, manifest } of projects) {
    const packed = path.join(output, category, component)
    await mkdir(packed, { recursive: true })
    const deployment =
      manifest.private ||
      Object.keys(manifest.dependencies ?? {}).some((name) => privatePackages.has(name))
    if (deployment) {
      // Private workspace dependencies are deployable, but pnpm refuses public packing.
      const target = path.join(packed, 'deploy')
      run('pnpm', [
        'deploy',
        '--filter',
        `./${category}/${component}`,
        '--prod',
        '--legacy',
        target,
      ])
      run('tar', ['-C', target, '-czf', path.join(packed, 'artifact.tgz'), '.'])
    } else {
      run('pnpm', ['--filter', `./${category}/${component}`, 'pack', '--pack-destination', packed])
    }
    const archives = (await readdir(packed)).filter((name) => name.endsWith('.tgz'))
    assert.equal(archives.length, 1, manifest.name)
    const listing = run('tar', ['-tzf', path.join(packed, archives[0])])
      .stdout.trim()
      .split('\n')
      .map((name) => (name.startsWith('./') ? `package/${name.slice(2)}` : name))
      .filter((name) => !name.includes('/node_modules/'))
    assert.ok(listing.includes('package/dist/index.js'), manifest.name)
    assert.deepEqual(productionEntries(listing), [], manifest.name)
    if (manifest.name === '@ban/ban-district-admin' || manifest.name === '@ban/postal-code') {
      const postal = manifest.name === '@ban/postal-code'
      assert.ok(listing.includes(postal ? 'package/dist/server.js' : 'package/dist/cli.js'))
      // Sans configuration, l'entrée de l'image doit refuser le démarrage du consommateur.
      const probe = run(process.execPath, ['dist/index.js'], {
        cwd: path.join(packed, 'deploy'),
        env: { PATH: process.env.PATH },
        failure: true,
      })
      assert.equal(probe.status, 1)
      assert.match(
        probe.stderr,
        postal ? /postal-code.*Worker startup failed/ : /ban-district-admin.*worker startup failed/,
      )
    }
    if (manifest.name === '@ban/prisma-client') {
      assert.ok(listing.includes('package/prisma.config.ts'))
      assert.ok(listing.includes('package/prisma/schema.prisma'))
      assert.ok(listing.includes('package/scripts/bootstrap.sh'))
      const sourceMigrations = await readdir(
        path.join(repository, category, component, 'prisma/migrations'),
        { recursive: true },
      )
      const expected = sourceMigrations
        .filter((name) => name.endsWith('migration.sql'))
        .map((name) => `package/prisma/migrations/${name}`)
        .sort()
      assert.ok(expected.length > 0)
      assert.deepEqual(listing.filter((name) => name.endsWith('/migration.sql')).sort(), expected)
    }
  }
})

test('an isolated exporter deployment loads Rascal and its built Prisma client', async (t) => {
  const target = await deployProductionPackage(t, './apps/ban-core-exporter')
  assert.ok((await readFile(path.join(target, 'dist/index.js'), 'utf8')).length)
  await assert.rejects(readFile(path.join(target, 'dist/schema-docs/index.html')), {
    code: 'ENOENT',
  })
  run(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import assert from 'node:assert/strict';

       import rascal from 'rascal';

       import { pool, getPrismaClient, Prisma } from '@ban/prisma-client';

       assert.equal(typeof rascal.BrokerAsPromised.create, 'function');
       assert.equal(pool.totalCount, 0);
       assert.equal(typeof Prisma.sql, 'function');
       const client = getPrismaClient();
       assert.equal(typeof client.address.findMany, 'function');
       await client.$disconnect();
       assert.equal(pool.totalCount, 0);
       await pool.end();`,
    ],
    { cwd: target },
  )
})

test('an isolated ban-core-api deployment resolves dotenv for its data routes', async (t) => {
  const target = await deployProductionPackage(t, './apps/ban-core-api')
  run(
    process.execPath,
    ['--input-type=module', '--eval', 'import.meta.resolve("dotenv/config.js")'],
    { cwd: path.join(target, 'dist/routes/data') },
  )
})

test('an isolated Prisma client deployment loads its Prisma configuration', async (t) => {
  const target = await deployProductionPackage(t, './packages/prisma-client')
  run(process.execPath, ['--input-type=module', '--eval', 'await import("./prisma.config.ts")'], {
    cwd: target,
  })
})

test('an isolated @ban/api deployment resolves public declaration dependencies', async (t) => {
  const target = await deployProductionPackage(t, './packages/api')
  const declarations = path.join(target, 'dist/index.d.ts')
  assert.ok((await readFile(declarations, 'utf8')).length)

  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  }
  for (const specifier of ['@prisma/client/runtime/client', 'zod']) {
    const result = ts.resolveModuleName(
      specifier,
      declarations,
      options,
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.ESNext,
    )
    assert.ok(result.resolvedModule, `${specifier} must resolve from the packaged declarations`)
  }
})
