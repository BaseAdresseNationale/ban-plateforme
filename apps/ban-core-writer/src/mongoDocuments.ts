import type { Document } from 'mongodb'

import type { getBanObjectsFromBalRows } from './helper.js'

export type BanObjects = ReturnType<typeof getBanObjectsFromBalRows>
export type MongoKind = keyof BanObjects

const banReferences = new Set([
  'id',
  'districtID',
  'districtId',
  'mainCommonToponymID',
  'secondaryCommonToponymIDs',
  'mainId',
  'targetKeys',
])

function project(value: unknown, withIds: boolean, storedAt: string, field?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => project(item, withIds, storedAt))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => withIds || !banReferences.has(key))
        .map(([key, item]): [string, unknown] => {
          if (key === 'lastRecordDate') return [key, storedAt]
          if (field === 'insee' && key === 'cog' && typeof item === 'string') {
            return [key, item.trim()]
          }
          return [key, project(item, withIds, storedAt, key)]
        }),
    )
  }
  return value
}

/** Les clés de regroupement restent privées ; seules les valeurs sont diffusables. */
export function projectMongoObjects(objects: BanObjects, withIds: boolean, storedAt: string) {
  const result = {} as Record<MongoKind, [string, Document][]>
  for (const kind of Object.keys(objects) as MongoKind[]) {
    result[kind] = Object.entries(objects[kind]).map(([key, entity]) => [
      key,
      { ...(project(entity, withIds, storedAt) as Document), storedAt },
    ])
  }
  return result
}
