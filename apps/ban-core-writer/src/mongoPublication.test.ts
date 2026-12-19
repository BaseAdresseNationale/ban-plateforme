import type { Db } from 'mongodb'
import { describe, expect, it, vi } from 'vitest'

import { getBanObjectsFromBalRows } from './helper.js'
import { createMongoPublication, publicationCollections as names } from './mongoPublication.js'

const objects = () =>
  getBanObjectsFromBalRows(
    [{ commune_insee: '96001', voie_nom: 'Fictive', numero: '0' }],
    'fra',
    false,
  )
const receipt = {
  id: 'fictive',
  fingerprint: 'f'.repeat(64),
  rank: '2',
  postgres_done: true,
  with_ids: false,
}

describe('MongoDB publication failures without services', () => {
  it('propagates a storage failure without replacing or deleting the previous publication', async () => {
    const active = { _id: '96001', version: 'previous', rank: '1' }
    const manifests = {
      findOne: vi.fn().mockResolvedValue(active),
      insertOne: vi.fn(),
      replaceOne: vi.fn(),
    }
    const versions = {
      insertOne: vi.fn().mockRejectedValue(new Error('Synthetic Mongo write failure')),
    }
    const documents = { deleteMany: vi.fn() }
    const collection = vi.fn((name: string) => {
      if (name === names.manifests) return manifests
      if (name === names.versions) return versions
      if (name === names.documents) return documents
      throw new Error('Legacy collection access is forbidden')
    })
    const store = createMongoPublication({ collection } as unknown as Db)
    await expect(store.publish(receipt, objects(), false)).rejects.toThrow('Mongo write failure')
    expect(await store.manifest('96001')).toEqual(active)
    expect(manifests.insertOne).not.toHaveBeenCalled()
    expect(manifests.replaceOne).not.toHaveBeenCalled()
    expect(documents.deleteMany).not.toHaveBeenCalled()
  })
  it('rejects a missing canonical decision before writing any version', async () => {
    const insertOne = vi.fn()
    const store = createMongoPublication({ collection: () => ({ insertOne }) } as unknown as Db)
    await expect(
      store.prepare('96001', { ...receipt, postgres_done: false }, objects(), false),
    ).rejects.toThrow('canonique')
    expect(insertOne).not.toHaveBeenCalled()
  })
})
