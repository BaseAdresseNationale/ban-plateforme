import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { build } from 'tsup'

const directory = fileURLToPath(new URL('../', import.meta.url))
const id = '11111111-1111-4111-8111-111111111111'
const from = '2026-01-01T00:00:00.000Z'
const to = '2026-01-02T00:00:00.000Z'

test('timeline and NDJSON diffs preserve absent values and falsy business values without PostgreSQL', async (t) => {
  await mkdir(path.join(directory, 'dist'), { recursive: true })
  const output = await mkdtemp(path.join(directory, 'dist/nullish-diff-test-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  await build({
    entry: [
      path.join(directory, 'prisma/extensions/rangeValidity.ts'),
      path.join(directory, 'prisma/extensions/exportNdjson.progress.batch.ts'),
    ],
    outDir: output,
    tsconfig: path.join(directory, 'tsconfig.json'),
    format: ['esm'],
    target: 'node24',
    splitting: false,
    silent: true,
  })
  const { withRangeValidity } = await import(
    pathToFileURL(path.join(output, 'rangeValidity.js')).href
  )
  const { exportNdjson } = await import(
    pathToFileURL(path.join(output, 'exportNdjson.progress.batch.js')).href
  )
  const cases = [
    [undefined, { nested: true }],
    [null, { nested: true }],
    [{ nested: true }, undefined],
    [{ nested: true }, null],
    [undefined, null],
    [null, undefined],
    [undefined, 0],
    [null, false],
    [0, null],
    [false, undefined],
    [null, ''],
    ['', undefined],
    [undefined, undefined],
    [null, null],
  ]
  for (const [before, after] of cases) {
    await t.test(`${String(before)} -> ${String(after)}`, async () => {
      const queries = []
      const prisma = {
        $extends: (extension) => extension.client,
        $queryRaw: async (query) => {
          const at = query.values.find((value) => value instanceof Date)
          assert.ok(at, 'A snapshot must specify its date')
          queries.push(at.toISOString())
          return [
            {
              id,
              data: { id, value: at.toISOString() === from ? before : after },
              valid_from: new Date(from),
              valid_to: null,
            },
          ]
        },
        timeline: { address: { diffWindow: async () => ({ ids: [id], total: 1 }) } },
      }
      const expected = before === after ? [] : [{ path: 'value', before, after }]
      const diff = await withRangeValidity(prisma).timeline.address.diff(id, from, to)
      assert.deepEqual(diff.changes, expected)
      assert.equal(diff.changed, expected.length > 0)
      const lines = []
      for await (const line of exportNdjson(prisma, {
        from,
        to,
        types: ['addresses'],
        includeChanges: true,
      })) {
        lines.push(JSON.parse(line))
      }
      assert.equal(lines.length, 2)
      assert.equal(lines[1].event, 'updated')
      assert.deepEqual(lines[1].changes, JSON.parse(JSON.stringify(expected)))
      assert.deepEqual(queries, [from, to, to, from])
    })
  }
})
