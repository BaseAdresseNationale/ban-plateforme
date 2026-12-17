import type { ClientSession, Collection } from 'mongodb'

import type { getBanObjectsFromBalRows } from './helper.js'

type BanObjects = ReturnType<typeof getBanObjectsFromBalRows>
type Collections = Record<keyof BanObjects, Collection>

function withoutBanIds(entity: Record<string, unknown>): Record<string, unknown> {
  const { id, districtID, mainCommonToponymID, secondaryCommonToponymIDs, ...result } = entity
  for (const field of ['district', 'districts', 'mainCommonToponym']) {
    if (result[field]) result[field] = withoutBanIds(result[field] as Record<string, unknown>)
  }
  if (result.secondaryCommonToponyms) {
    result.secondaryCommonToponyms = (
      result.secondaryCommonToponyms as Record<string, unknown>[]
    ).map(withoutBanIds)
  }
  const meta = entity.meta as Record<string, Record<string, unknown>> | undefined
  if (meta?.insee) {
    const { mainId, ...insee } = meta.insee
    result.meta = { ...meta, insee }
  }
  return result
}

export async function publishMongo(
  collections: Collections,
  objects: BanObjects,
  withIds: boolean,
  session: ClientSession,
) {
  const districts = Object.values(objects.districts)
  const codes = districts.map((district) => (district.meta.insee as { cog: string }).cog)
  const districtIds = Object.keys(objects.districts)
  const storedAt = new Date().toISOString()
  // Le COG reste stable lorsque les clés internes ou les Ban-ID changent.
  for (const [kind, documents] of Object.entries(objects)) {
    const collection = collections[kind as keyof Collections]
    await collection.deleteMany(
      {
        $or: [
          { 'meta.insee.cog': { $in: codes } },
          { [kind === 'districts' ? 'id' : 'districtID']: { $in: districtIds } },
        ],
      },
      { session },
    )
    const published = Object.values(documents).map((document) => ({
      ...(withIds ? document : withoutBanIds(document)),
      storedAt,
    }))
    if (published.length) await collection.insertMany(published, { session })
  }
}
