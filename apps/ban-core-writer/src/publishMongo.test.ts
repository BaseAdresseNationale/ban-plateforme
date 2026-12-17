import type { ClientSession, Collection } from 'mongodb'
import { describe, expect, it, vi } from 'vitest'

import { getBanObjectsFromBalRows } from './helper.js'
import { publishMongo } from './publishMongo.js'

const row = {
  commune_insee: '96001',
  id_ban_commune: 'source-district',
  id_ban_toponyme: 'source-toponym',
  id_ban_adresse: 'source-address',
  id_ban_toponymes_secondaires: 'source-secondary',
  voie_nom: 'Voie fictive',
  numero: '0',
  cle_interop: 'legacy-key',
}
const session = {} as ClientSession
function collections() {
  const make = () => ({
    deleteMany: vi.fn().mockResolvedValue({}),
    insertMany: vi.fn().mockResolvedValue({}),
  })
  return { districts: make(), commonToponyms: make(), addresses: make() }
}

describe('MongoDB published documents', () => {
  it('omits synthetic and source Ban-IDs from fallback documents and nested parents', async () => {
    const mongo = collections()
    const objects = getBanObjectsFromBalRows([row], 'fra', false)
    await publishMongo(
      mongo as unknown as Record<keyof typeof mongo, Collection>,
      objects,
      false,
      session,
    )
    for (const collection of Object.values(mongo)) {
      const docs = collection.insertMany.mock.calls[0][0]
      const serialized = JSON.stringify(docs)
      expect(serialized).not.toMatch(
        /no-id-|source-district|source-toponym|source-address|source-secondary/,
      )
      expect(docs[0]).not.toHaveProperty('id')
      expect(docs[0].meta.insee).not.toHaveProperty('mainId')
      expect(docs[0].meta.insee.cog).toBe('96001')
      expect(docs[0].meta.ban.DEPRECATED_cleInterop).toBe('legacy-key')
      expect(collection.deleteMany.mock.calls[0][0].$or[0]).toEqual({
        'meta.insee.cog': { $in: ['96001'] },
      })
    }
    expect(objects.addresses[Object.keys(objects.addresses)[0]].id).toContain('no-id-')
    const address = mongo.addresses.insertMany.mock.calls[0][0][0]
    expect(address.districts).not.toHaveProperty('id')
    expect(address.mainCommonToponym).not.toHaveProperty('districtID')
    expect(address.number).toBe('0')
  })
  it.each(['', '99999'])('avoids empty inserts for a toponym-only BAL (%s)', async (numero) => {
    const mongo = collections()
    const objects = getBanObjectsFromBalRows([{ ...row, id_ban_adresse: '', numero }], 'fra')
    await publishMongo(
      mongo as unknown as Record<keyof typeof mongo, Collection>,
      objects,
      true,
      session,
    )
    expect(mongo.addresses.insertMany).not.toHaveBeenCalled()
    expect(mongo.addresses.deleteMany).toHaveBeenCalledOnce()
    expect(mongo.commonToponyms.insertMany.mock.calls[0][0][0].id).toBe('source-toponym')
  })
  it('publishes the supplied Ban-IDs after PostgreSQL succeeds', async () => {
    const mongo = collections()
    const objects = getBanObjectsFromBalRows([row], 'fra')
    await publishMongo(
      mongo as unknown as Record<keyof typeof mongo, Collection>,
      objects,
      true,
      session,
    )
    const address = mongo.addresses.insertMany.mock.calls[0][0][0]
    expect(address.id).toBe('source-address')
    expect(address.districtID).toBe('source-district')
    expect(address.mainCommonToponymID).toBe('source-toponym')
    expect(address.secondaryCommonToponymIDs).toEqual(['source-secondary'])
  })
  it('propagates a partial MongoDB failure instead of reporting success', async () => {
    const mongo = collections()
    mongo.commonToponyms.insertMany.mockRejectedValueOnce(new Error('Mongo write failed'))
    await expect(
      publishMongo(
        mongo as unknown as Record<keyof typeof mongo, Collection>,
        getBanObjectsFromBalRows([row], 'fra'),
        true,
        session,
      ),
    ).rejects.toThrow('Mongo write failed')
  })
})
