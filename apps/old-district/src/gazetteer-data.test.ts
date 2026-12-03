import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { GazetteerDataError, validateGazetteer } from './gazetteer-data.js'
import { createFixture } from './test-support/fixture.js'

test('missing files are diagnosed without creating SQLite files', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    validateGazetteer(path.join(dir, 'missing.sqlite')),
    (error) => error instanceof GazetteerDataError && error.reason === 'missing',
  )
  assert.deepEqual(await readdir(dir), [])
})

test('real Keyv SQLite fixture is checked read-only with optional SHA-256', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'reference.sqlite')
  createFixture(file)
  const before = await readFile(file)
  await validateGazetteer(file, createHash('sha256').update(before).digest('hex'))
  assert.deepEqual(await readFile(file), before)
  await assert.rejects(validateGazetteer(file, '0'.repeat(64)), /SHA-256/)
})

test('empty, HTML, unrelated SQLite and invalid contours are rejected', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, content] of [
    ['empty', ''],
    ['html', '<html>Erreur</html>'],
  ]) {
    const file = path.join(dir, name)
    await writeFile(file, content)
    await assert.rejects(
      validateGazetteer(file),
      (error) => error instanceof GazetteerDataError && error.reason === 'invalid',
    )
  }
  const unrelated = path.join(dir, 'unrelated.sqlite')
  const db = new DatabaseSync(unrelated)
  db.exec('CREATE TABLE other (id TEXT)')
  db.close()
  await assert.rejects(validateGazetteer(unrelated), /invalide/)
  const file = path.join(dir, 'reference.sqlite')
  createFixture(file)
  const invalid = new DatabaseSync(file)
  invalid.prepare('DELETE FROM keyv WHERE key = ?').run('keyv:item_0')
  invalid.close()
  await assert.rejects(validateGazetteer(file), /invalide/)
})

test('a list containing a known type is not a valid Gazetteer type', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-type-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'reference.sqlite')
  createFixture(file)
  const db = new DatabaseSync(file)
  db.exec(
    "UPDATE keyv SET value = json_set(value, '$.value.type', json_array('commune')) WHERE key = 'keyv:item_0'",
  )
  db.close()
  await assert.rejects(validateGazetteer(file), /invalide/)
})

test('the validated Keyv fixture is readable by the actual Gazetteer library', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gazetteer-library-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'reference.sqlite')
  // Une commune ancienne exigerait un rattachement réel dans le COG de la bibliothèque.
  createFixture(file, 'commune')
  await validateGazetteer(file)
  const { createGazetteer } = await import('@ban-team/gazetteer')
  const gazetteer = await createGazetteer({ dbPath: file })
  const internal = gazetteer as unknown as {
    _db: { opts: { store: { close(): Promise<() => Promise<void>> } } }
    _getItem(id: string): Promise<{ nom: string }>
  }
  try {
    assert.equal((await internal._getItem('item_0')).nom, 'Commune fictive')
    assert.deepEqual(await gazetteer.find({ lon: 0.75, lat: 0.25 }), {
      commune: { code: '96001', nom: 'Commune fictive' },
    })
    assert.equal(await gazetteer.find({ lon: 10, lat: 10 }), null)
  } finally {
    // L’adaptateur SQLite renvoie la fonction de fermeture sans l’exécuter.
    const close = await internal._db.opts.store.close()
    await close()
  }
})
