import { expect, it, vi } from 'vitest'

import { createPublishedCommuneReader } from './published-communes.js'

const districtId = '00000000-0000-4000-8000-000000000001'
const alias = {
  _id: 'alias-fictional',
  alias: '2A999',
  districtId,
  versionId: 'published-v1',
  documentId: 'document-fictional',
  kind: 'district',
}
const payload = {
  id: '2A999',
  type: 'commune',
  codeCommune: '2A999',
  banId: districtId,
  nomCommune: 'Commune fictive',
  nbVoies: 1,
  nbNumeros: 2,
  nbLieuxDits: 0,
  nbNumerosCertifies: 1,
  idRevision: 'published-fictional',
  dateRevision: null,
  typeComposition: 'bal',
  codesPostaux: ['00001'],
  voies: [
    {
      id: 'voie',
      type: 'voie',
      banId: 'synthetic',
      idVoie: 'voie',
      nomVoie: 'Voie fictive',
      private: 'not-returned',
    },
  ],
}
const document = {
  _id: alias.documentId,
  schemaVersion: 1,
  districtId,
  versionId: alias.versionId,
  kind: 'district',
  banId: districtId,
  payload,
  legacyDeprecatedId: '2a999',
}
const manifest = {
  _id: districtId,
  schemaVersion: 1,
  versionId: alias.versionId,
  sourceId: 'synthetic',
  generation: 1,
  administrativeRevision: 1,
  documentCount: 1,
  publishedAt: new Date('2026-01-01'),
}
const fixture = () => ({
  aliases: vi.fn().mockResolvedValue([alias]),
  manifests: vi.fn().mockResolvedValue([manifest]),
  document: vi.fn().mockResolvedValue(document),
})
it('reads only the manifest-selected publication and returns a private minimal summary', async () => {
  const store = fixture()
  store.aliases.mockResolvedValue([{ ...alias, versionId: 'obsolete', documentId: 'old' }, alias])
  const result = await createPublishedCommuneReader(store)(['2A999', '2A999'])
  expect(result).toEqual([
    {
      codeCommune: '2A999',
      nomCommune: 'Commune fictive',
      idRevision: 'published-fictional',
      dateRevision: null,
      nbVoies: 1,
      nbNumeros: 2,
      nbLieuxDits: 0,
      nbNumerosCertifies: 1,
    },
  ])
  expect(store.document).toHaveBeenCalledWith(alias.documentId, alias.versionId, undefined)
  expect(store.aliases).toHaveBeenCalledTimes(1)
})
it('preserves absence and optional revision fields without manufacturing an unpublished commune', async () => {
  const store = fixture()
  store.aliases.mockResolvedValue([])
  expect(await createPublishedCommuneReader(store)(['2A999'])).toEqual([])
  expect(store.manifests).not.toHaveBeenCalled()
  store.aliases.mockResolvedValue([alias])
  const { idRevision: _id, dateRevision: _date, ...withoutRevision } = payload
  store.document.mockResolvedValue({ ...document, payload: withoutRevision })
  expect((await createPublishedCommuneReader(store)(['2A999']))[0]).not.toHaveProperty('idRevision')
})
it('restarts all reads after cleanup races and accepts the newly published version', async () => {
  const store = fixture()
  store.document.mockResolvedValueOnce(null).mockResolvedValue(document)
  expect(await createPublishedCommuneReader(store)(['2A999'])).toHaveLength(1)
  expect(store.aliases).toHaveBeenCalledTimes(2)
  expect(store.manifests).toHaveBeenCalledTimes(2)
})
it('limits cleanup retries and treats stale aliases without a manifest as unpublished', async () => {
  const store = fixture()
  store.manifests.mockResolvedValue([])
  expect(await createPublishedCommuneReader(store)(['2A999'])).toEqual([])
  expect(store.aliases).toHaveBeenCalledTimes(3)
  store.manifests.mockResolvedValue([manifest])
  store.document.mockResolvedValue(null)
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
})
it('refuses ambiguous active aliases and over-limit results without truncation', async () => {
  const store = fixture()
  store.aliases.mockResolvedValue([alias, { ...alias, documentId: 'other' }])
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
  store.aliases.mockResolvedValue(Array(1001).fill(alias))
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
  expect(store.document).not.toHaveBeenCalled()
})
it.each([
  { schemaVersion: 2 },
  { districtId: 'other' },
  { versionId: 'wrong' },
  { kind: 'address' },
  { payload: { ...payload, nbNumeros: -1 } },
  { payload: { ...payload, nbVoies: 1.5 } },
  { payload: { ...payload, codeCommune: '2B999' } },
  { payload: { ...payload, banId: 'other' } },
])('rejects malformed or inconsistent documents: %j', async (patch) => {
  const store = fixture()
  store.document.mockResolvedValue({ ...document, ...patch })
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
})
it('rejects unsupported manifests and malformed aliases', async () => {
  const store = fixture()
  store.manifests.mockResolvedValue([
    { _id: districtId, schemaVersion: 2, versionId: alias.versionId },
  ])
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
  store.aliases.mockResolvedValue([{ ...alias, kind: 'address' }])
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
})
it('bounds concurrency and aborts the whole response on deadline instead of returning partial data', async () => {
  vi.useFakeTimers()
  try {
    const store = fixture()
    store.aliases.mockImplementation(() => new Promise(() => {}))
    const pending = createPublishedCommuneReader(
      store,
      10,
    )(Array.from({ length: 20 }, (_, i) => String(i)))
    const rejected = expect(pending).rejects.toThrow('unavailable')
    expect(store.aliases).toHaveBeenCalledTimes(8)
    await vi.advanceTimersByTimeAsync(10)
    await rejected
    expect(store.aliases).toHaveBeenCalledTimes(8)
  } finally {
    vi.useRealTimers()
  }
})

it('distinguishes changing manifests from stable inactive aliases', async () => {
  const store = fixture()
  for (const versionId of ['first', 'second', 'third'])
    store.manifests.mockResolvedValueOnce([{ ...manifest, versionId }])
  const read = createPublishedCommuneReader(store)
  await expect(read(['2A999'])).rejects.toThrow('unavailable')
  expect(store.manifests).toHaveBeenCalledTimes(3)
  expect(store.document).not.toHaveBeenCalled()
  store.manifests.mockResolvedValue([{ ...manifest, versionId: 'new' }])
  expect(await read(['2A999'])).toEqual([])
})
it('includes districts with no manifest in the stability check', async () => {
  const store = fixture()
  store.manifests.mockResolvedValue([])
  store.aliases
    .mockResolvedValueOnce([alias])
    .mockResolvedValueOnce([alias])
    .mockResolvedValueOnce([{ ...alias, districtId: 'other' }])
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
})
it('rejects an incomplete manifest even if its version matches', async () => {
  const store = fixture()
  store.manifests.mockResolvedValue([{ ...manifest, sourceId: '' }])
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
  expect(store.document).not.toHaveBeenCalled()
})
it.each([
  { legacyDeprecatedId: '' },
  { payload: { ...payload, voies: null } },
  { payload: { ...payload, voies: [{}] } },
  { payload: { ...payload, codesPostaux: [123] } },
  { payload: { ...payload, banIdDistrict: 'other' } },
  { payload: { ...payload, region: 1 } },
])('does not expose a status for a publication rejected by Lookup %#', async (patch) => {
  const store = fixture()
  store.document.mockResolvedValue({ ...document, ...patch })
  await expect(createPublishedCommuneReader(store)(['2A999'])).rejects.toThrow('unavailable')
})

it('refuses duplicate and unrelated manifests in batch responses', async () => {
  const store = fixture()
  const read = createPublishedCommuneReader(store)
  for (const rows of [[manifest, manifest], [{ ...manifest, _id: 'unrelated' }]]) {
    store.manifests.mockResolvedValue(rows)
    await expect(read(['2A999'])).rejects.toThrow('unavailable')
  }
  expect(store.document).not.toHaveBeenCalled()
})
