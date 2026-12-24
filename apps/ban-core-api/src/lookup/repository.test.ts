import type { Db } from 'mongodb'
import { describe, expect, it, vi } from 'vitest'

import type { LookupKind, LookupManifest } from '@ban/shared-lib'

import { LookupUnavailable, createLookupReader, createMongoLookupStore } from './repository.js'
import { ids, storedDocument } from './test-support.js'

const manifest = (versionId = 'version-1', districtId = ids[0]): LookupManifest => ({
  _id: districtId,
  schemaVersion: 1,
  versionId,
  sourceId: 'synthetic-source',
  generation: 1,
  administrativeRevision: 1,
  publishedAt: new Date('2026-01-01T00:00:00Z'),
  documentCount: 3,
})
const fixture = (kind: LookupKind = 'address', version = 'version-1') => {
  const document = storedDocument(kind, version)
  const alias = {
    _id: 'synthetic-alias',
    alias: document.banId,
    districtId: ids[0],
    versionId: version,
    documentId: document._id,
    kind,
  }
  const store = {
    aliases: vi.fn(async (_id: string) => [alias]),
    manifest: vi.fn(async (_id: string) => manifest(version)),
    document: vi.fn(async (_documentId: string, _versionId: string) => document as unknown),
  }
  return { alias, document, store, read: createLookupReader(store) }
}

describe('versioned Mongo lookup', () => {
  it.each(['district', 'toponym', 'address'] as LookupKind[])(
    'returns the entire stored %s payload without composition',
    async (kind) => {
      const test = fixture(kind)
      expect(await test.read(test.alias.alias)).toBe(test.document.payload)
      expect(test.store.document).toHaveBeenCalledExactlyOnceWith(test.document._id, 'version-1')
    },
  )
  it('returns 404 only after three full scans of obsolete aliases', async () => {
    const test = fixture()
    test.store.manifest.mockResolvedValue(manifest('new-version'))
    expect(await test.read(test.alias.alias)).toBeNull()
    expect(test.store.aliases).toHaveBeenCalledTimes(3)
    expect(test.store.document).not.toHaveBeenCalled()
  })
  it('reports unavailability when every scan crosses a manifest cutover', async () => {
    const test = fixture()
    for (let version = 1; version <= 3; version++) {
      test.store.aliases.mockResolvedValueOnce([{ ...test.alias, versionId: `version-${version}` }])
      test.store.manifest.mockResolvedValueOnce(manifest(`version-${version + 1}`))
    }
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
    expect(test.store.aliases).toHaveBeenCalledTimes(3)
    expect(test.store.document).not.toHaveBeenCalled()
  })
  it('does not report absence if the manifest cutover crossed the alias scan', async () => {
    const test = fixture()
    const next = storedDocument('address', 'version-2')
    test.store.manifest.mockResolvedValue(manifest('version-2'))
    test.store.aliases
      .mockResolvedValueOnce([test.alias])
      .mockResolvedValue([{ ...test.alias, versionId: 'version-2', documentId: next._id }])
    test.store.document.mockResolvedValue(next)
    expect(await test.read(test.alias.alias)).toBe(next.payload)
    expect(test.store.aliases).toHaveBeenCalledTimes(2)
  })
  it('restarts aliases/manifests/document together if cleanup removed the selected version', async () => {
    const test = fixture()
    const next = storedDocument('address', 'version-2')
    test.store.document.mockResolvedValueOnce(null).mockResolvedValue(next)
    test.store.aliases
      .mockResolvedValueOnce([test.alias])
      .mockResolvedValue([{ ...test.alias, versionId: 'version-2', documentId: next._id }])
    test.store.manifest.mockResolvedValueOnce(manifest()).mockResolvedValue(manifest('version-2'))
    expect(await test.read(test.alias.alias)).toBe(next.payload)
    expect(test.store.document.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      [test.document._id, 'version-1'],
      [next._id, 'version-2'],
    ])
  })
  it('fails closed after three missing documents rather than returning a partial response', async () => {
    const test = fixture()
    test.store.document.mockResolvedValue(null)
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
    expect(test.store.aliases).toHaveBeenCalledTimes(3)
    expect(test.store.document).toHaveBeenCalledTimes(3)
  })
  it('deduplicates multiple aliases pointing to the same active document', async () => {
    const test = fixture()
    test.store.aliases.mockResolvedValue([test.alias, { ...test.alias, _id: 'duplicate' }])
    expect(await test.read(test.alias.alias)).toBe(test.document.payload)
    expect(test.store.document).toHaveBeenCalledOnce()
  })
  it('never chooses arbitrarily between two active objects or communes', async () => {
    const test = fixture()
    const other = ids[1]
    test.store.aliases.mockResolvedValue([
      test.alias,
      { ...test.alias, _id: 'other', districtId: other, documentId: 'other-object' },
    ])
    test.store.manifest.mockImplementation(async (id?: string) => manifest('version-1', id))
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
    expect(test.store.document).not.toHaveBeenCalled()
  })
  it('returns absence immediately for a never-known alias', async () => {
    const test = fixture()
    test.store.aliases.mockResolvedValue([])
    expect(await test.read('unknown')).toBeNull()
    expect(test.store.aliases).toHaveBeenCalledOnce()
  })
  it('resolves uppercase UUID spelling to its canonical alias without touching the payload', async () => {
    const test = fixture()
    const id = '000000ab-0000-4000-8000-000000096003'
    test.document.banId = id
    test.document.payload.banId = id
    test.document.payload.adressesOriginales = [{ id }]
    test.alias.alias = id
    expect(await test.read(id.toUpperCase())).toBe(test.document.payload)
    expect(test.store.aliases).toHaveBeenCalledExactlyOnceWith(id)
  })
  it('keeps literal legacy aliases and does not normalize Unicode or punctuation', async () => {
    const test = fixture()
    const id = '96001_abcd_00012_étage / bis'
    test.document.legacyDeprecatedId = id
    test.document.payload.id = id
    test.alias.alias = id
    expect(await test.read(id)).toBe(test.document.payload)
    expect(test.store.aliases).toHaveBeenCalledWith(id)
  })
  it.each([
    { schemaVersion: 2 },
    { versionId: 'wrong' },
    { districtId: 'other' },
    { kind: 'district' },
    { payload: {} },
    { payload: { ...storedDocument().payload, codePostal: 123 } },
    { banId: 'other' },
    { legacyDeprecatedId: 'other' },
  ])('rejects corrupt document metadata or payload %#', async (changes) => {
    const test = fixture()
    test.store.document.mockResolvedValue({ ...test.document, ...changes })
    await expect(test.read(test.alias.alias)).rejects.toThrow('Lookup snapshot unavailable')
  })
  it('rejects a district published under another district manifest', async () => {
    const test = fixture('district')
    test.document.banId = ids[1]
    test.document.payload.banId = ids[1]
    test.alias.alias = ids[1]
    await expect(test.read(ids[1])).rejects.toBeInstanceOf(LookupUnavailable)
  })
  it('rejects contradictory district references but accepts their absence', async () => {
    const address = fixture()
    address.document.payload.banIdDistrict = ids[1]
    await expect(address.read(address.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
    const toponym = fixture('toponym')
    toponym.document.payload.commune = {
      ...(toponym.document.payload.commune as object),
      banId: ids[1],
    }
    await expect(toponym.read(toponym.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
  })
  it('rejects a non-string toponym type', async () => {
    const test = fixture('toponym')
    test.document.payload.type = ['voie']
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
  })
  it('rejects an alias redirected to a different otherwise valid object', async () => {
    const test = fixture()
    test.alias.alias = 'unknown-but-corrupt-alias'
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
  })
  it('preserves COG case and accepts UUID, deprecated lowercase alias and COG for the same commune', async () => {
    const test = fixture('district')
    test.document.payload.id = '2A999'
    test.document.payload.codeCommune = '2A999'
    test.document.legacyDeprecatedId = '2a999'
    for (const id of [test.document.banId, '2a999', '2A999']) {
      test.alias.alias = id
      expect(await test.read(id)).toBe(test.document.payload)
      expect(test.document.payload.id).toBe('2A999')
    }
  })
  it('does not expose errors containing private MongoDB details', async () => {
    const test = fixture()
    test.store.aliases.mockRejectedValue(new Error('private connection URI'))
    await expect(test.read(test.alias.alias)).rejects.toThrow('Lookup snapshot unavailable')
  })
  it('bounds alias scanning and never hides an overflow behind a partial answer', async () => {
    const test = fixture()
    test.store.aliases.mockResolvedValue(Array.from({ length: 1001 }, () => test.alias))
    await expect(test.read(test.alias.alias)).rejects.toBeInstanceOf(LookupUnavailable)
  })
})

it('adapts only the three prepared Mongo collections, with primary reads and deadlines', async () => {
  const aliases = vi.fn(async () => [])
  const limit = vi.fn((_maximum: number) => ({ toArray: aliases }))
  const find = vi.fn((_filter: unknown, _options: unknown) => ({ limit }))
  const findOne = vi.fn(async (_filter: unknown, _options: unknown) => null)
  const collection = vi.fn((_name: string) => ({ find, findOne }))
  const store = createMongoLookupStore({ collection } as unknown as Db)
  await store.aliases('literal.alias')
  await store.manifest(ids[0])
  await store.document('doc', 'version')
  expect(collection.mock.calls.map((call) => call[0])).toEqual([
    'lookupAliases',
    'lookupManifests',
    'lookupDocuments',
  ])
  expect(find).toHaveBeenCalledWith(
    { alias: 'literal.alias' },
    { maxTimeMS: 5000, readPreference: 'primary' },
  )
  expect(limit).toHaveBeenCalledWith(1001)
  expect(findOne.mock.calls[1][0]).toEqual({ _id: 'doc', versionId: 'version' })
})
