import assert from 'node:assert/strict'
import test from 'node:test'

import { checkPostgis } from '../scripts/check-postgis.mjs'

const check = (state) => checkPostgis({ query: async () => ({ rows: [state] }) })

test('installed PostGIS in public requires no installation privilege', async () => {
  await check({ installed: 'public', usable: true, superuser: false })
  await check({ installed: null, available: true, superuser: true })
})

test('mismatched database collation blocks migration even with usable PostGIS', async () => {
  await assert.rejects(
    check({ installed: 'public', usable: true, collationMismatch: true }),
    /Collation/,
  )
})

test('unavailable, inaccessible or misplaced PostGIS blocks deployment before Prisma', async () => {
  for (const state of [
    { installed: null, available: false, superuser: true },
    { installed: null, available: true, superuser: false },
    { installed: 'other', available: true, superuser: true },
    { installed: 'public', usable: false },
  ]) {
    await assert.rejects(check(state), /PostGIS/)
  }
  await assert.rejects(
    checkPostgis({
      query: async () => {
        throw new Error('offline')
      },
    }),
    /offline/,
  )
})
