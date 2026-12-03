import { DatabaseSync } from 'node:sqlite'

export function createFixture(
  dbPath: string,
  type: 'commune' | 'commune-ancienne' = 'commune-ancienne',
) {
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE keyv (key TEXT PRIMARY KEY, value TEXT)')
  const insert = db.prepare('INSERT INTO keyv VALUES (?, ?)')
  insert.run(
    'keyv:items',
    JSON.stringify({ value: [{ id: 'item_0', bbox: [0, 0, 1, 1] }], expires: null }),
  )
  insert.run(
    'keyv:item_0',
    JSON.stringify({
      value: {
        nom: 'Commune fictive',
        code: '96001',
        type,
        contour: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        },
      },
      expires: null,
    }),
  )
  db.close()
}
