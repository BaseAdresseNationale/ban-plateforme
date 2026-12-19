import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { createGazetteer } from '@ban-team/gazetteer'
import { afterEach, describe, expect, it } from 'vitest'

// Contrat réel entre le Gazetteer, le stockage Keyv historique et son pilote natif.
type GazetteerWithStorage = Awaited<ReturnType<typeof createGazetteer>> & {
  _db: {
    opts: {
      store: {
        close(): Promise<() => Promise<void>>
        query(sql: string): Promise<unknown[]>
      }
    }
  }
}

const require = createRequire(import.meta.url)
const gazetteerRequire = createRequire(require.resolve('@ban-team/gazetteer'))
const adapterRequire = createRequire(gazetteerRequire.resolve('@keyv/sqlite'))
const sqliteRoot = path.dirname(adapterRequire.resolve('sqlite3/package.json'))
const directories: string[] = []
const stores: GazetteerWithStorage['_db']['opts']['store'][] = []

afterEach(async () => {
  for (const store of stores.splice(0)) {
    // L'adaptateur Keyv historique expose ici la fonction de fermeture liée.
    const close = await store.close()
    await close()
  }
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ban-gazetteer-contract-'))
  directories.push(directory)
  return directory
}

async function fixture(corrupt = false) {
  const directory = await temporaryDirectory()
  const dbPath = path.join(directory, 'synthetic.sqlite')
  const database = new DatabaseSync(dbPath)
  try {
    // Format Keyv existant : deux colonnes, namespace et enveloppe JSON inchangés.
    database.exec('CREATE TABLE keyv (key VARCHAR(255) PRIMARY KEY, value TEXT)')
    const insert = database.prepare('INSERT INTO keyv (key, value) VALUES (?, ?)')
    insert.run(
      'keyv:items',
      JSON.stringify({ value: [{ id: 'synthetic-commune', bbox: [0, 0, 2, 2] }], expires: null }),
    )
    insert.run(
      'keyv:synthetic-commune',
      corrupt
        ? '{invalid synthetic JSON'
        : JSON.stringify({
            value: {
              type: 'commune',
              code: '99001',
              nom: 'Commune fictive é',
              contour: {
                type: 'Polygon',
                coordinates: [
                  [
                    [0, 0],
                    [2, 0],
                    [2, 2],
                    [0, 2],
                    [0, 0],
                  ],
                ],
              },
            },
            expires: null,
          }),
    )
  } finally {
    database.close()
  }
  const digest = () =>
    readFile(dbPath).then((body) => createHash('sha256').update(body).digest('hex'))
  return { dbPath, digest }
}

async function openGazetteer(dbPath: string, cacheEnabled = false) {
  const gazetteer = (await createGazetteer({ dbPath, cacheEnabled })) as GazetteerWithStorage
  stores.push(gazetteer._db.opts.store)
  return gazetteer
}

describe('Gazetteer SQLite compatibility', () => {
  it.each([false, true])(
    'reads the historical format without rewriting it, cache=%s',
    async (cache) => {
      const { dbPath, digest } = await fixture()
      const before = await digest()
      const gazetteer = await openGazetteer(dbPath, cache)
      const expected = { commune: { code: '99001', nom: 'Commune fictive é' } }
      expect(await gazetteer.find({ lon: 1, lat: 1 })).toEqual(expected)
      expect(await gazetteer.find({ lon: 1, lat: 1 })).toEqual(expected)
      expect(await gazetteer.find({ lon: 3, lat: 3 })).toBeNull()
      await expect(
        gazetteer._db.opts.store.query('SELECT * FROM missing_synthetic_table'),
      ).rejects.toThrow()
      expect(await gazetteer.find({ lon: 1, lat: 1 })).toEqual(expected)
      expect(await digest()).toBe(before)
    },
  )

  it('propagates corrupted stored data instead of reporting an empty geographic result', async () => {
    const { dbPath, digest } = await fixture(true)
    const before = await digest()
    const gazetteer = await openGazetteer(dbPath)
    await expect(gazetteer.find({ lon: 1, lat: 1 })).rejects.toThrow()
    expect(await gazetteer.find({ lon: 3, lat: 3 })).toBeNull()
    expect(await digest()).toBe(before)
  })

  it('extracts the SQLite source archive synchronously before removing its VERSION file', async () => {
    const directory = await temporaryDirectory()
    const source = path.join(directory, 'source')
    const output = path.join(directory, 'output')
    const folder = 'sqlite-synthetic'
    await mkdir(path.join(source, folder), { recursive: true })
    await mkdir(output)
    await writeFile(path.join(source, folder, 'sqlite3.c'), '/* synthetic SQLite source */')
    await writeFile(path.join(source, folder, 'VERSION'), 'synthetic-version')
    const archive = path.join(directory, `${folder}.tar.gz`)
    const tar = createRequire(path.join(sqliteRoot, 'package.json'))('tar') as {
      createSync(options: { cwd: string; file: string; gzip: boolean }, files: string[]): void
    }
    tar.createSync({ cwd: source, file: archive, gzip: true }, [folder])

    execFileSync(process.execPath, [path.join(sqliteRoot, 'deps/extract.js'), archive, output], {
      timeout: 10_000,
      stdio: 'pipe',
    })

    assert.equal(
      await readFile(path.join(output, folder, 'sqlite3.c'), 'utf8'),
      '/* synthetic SQLite source */',
    )
    await assert.rejects(access(path.join(output, folder, 'VERSION')), { code: 'ENOENT' })
  })
})
