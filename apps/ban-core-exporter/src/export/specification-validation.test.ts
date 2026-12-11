import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Ajv2020 } from 'ajv/dist/2020.js'
import { describe, expect, it } from 'vitest'

const spec = path.resolve(process.cwd(), 'specifications/ban-diff/v0.5')
const fixtures = path.join(spec, 'fixtures')
const read = (name: string) => JSON.parse(readFileSync(path.join(spec, 'schemas', name), 'utf8'))
const lines = (file: string) =>
  readFileSync(path.join(fixtures, file), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const validators = () => {
  const ajv = new Ajv2020({
    strict: false,
    formats: {
      'date-time': (v: string) => Number.isFinite(Date.parse(v)),
      uuid: (v: string) => uuidPattern.test(v),
    },
  })
  ajv.addSchema(read('ban-standard-definitions-v0.5.schema.json'))
  return {
    ajv,
    full: ajv.compile(read('ban-standard-full-v0.5.schema.json')),
    diff: ajv.compile(read('ban-standard-diff-v0.5.schema.json')),
  }
}
const streamValidator = (file: string) =>
  spawnSync(
    process.execPath,
    [path.join(spec, 'scripts/validate-ban-ndjson.mjs'), path.join(fixtures, file)],
    { encoding: 'utf8' },
  )
const validateRows = (rows: unknown[]) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'ban-standard-validation-'))
  try {
    const file = path.join(directory, 'stream.ndjson')
    writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    return spawnSync(process.execPath, [path.join(spec, 'scripts/validate-ban-ndjson.mjs'), file], {
      encoding: 'utf8',
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
const cases = (type: 'address' | 'toponym') => {
  const { full, diff } = validators()
  const original = lines('ban-standard-full-v0.5.ndjson').find((row) => row.type === type)
  const row = structuredClone(original)
  return [
    { name: 'full', row, states: [row.data], validate: full },
    ...['created', 'updated', 'disabled'].map((event) => {
      const states = [structuredClone(original.data)]
      if (event === 'updated') states.push(structuredClone(original.data))
      if (event === 'disabled') states[0].status = 'disabled'
      return {
        name: event,
        row: { type, event, data: states, meta: original.meta },
        states,
        validate: diff,
      }
    }),
  ]
}

describe('BAN Standard v0.5 specification artifacts', () => {
  it.each([
    'ban-standard-full-v0.5.ndjson',
    'ban-standard-diff-v0.5.ndjson',
    'ban-standard-created-disabled-v0.5.ndjson',
    ...[
      'step-0_full-start',
      'step-1_diff-first',
      'step-2_full-middle',
      'step-3_diff-second',
      'step-4_full-end',
    ].map((step) => 'administrative/' + step + '.ban-standard.ndjson'),
  ])('validates each line and the complete stream of %s without the implementation', (file) => {
    const { full, diff, ajv } = validators()
    const rows = lines(file)
    const validate = rows[0].meta.exportType === 'diff' ? diff : full
    for (const row of rows) expect(validate(row), ajv.errorsText(validate.errors)).toBe(true)
    const result = streamValidator(file)
    expect(result.status, result.stderr).toBe(0)
  })

  it.each([
    'ban-standard-diff-disabled-active.ndjson',
    'ban-standard-diff-updated-single-state.ndjson',
    'ban-standard-full-address-mismatch.ndjson',
    'ban-standard-diff-invalid-period.ndjson',
  ])('rejects invalid stream %s', (file) =>
    expect(streamValidator('invalid/' + file).status).not.toBe(0),
  )

  it.each(['district', 'toponym', 'address'])(
    'requires the same object id in both updated %s states',
    (type) => {
      const [start, ...rest] = lines('ban-standard-diff-v0.5.ndjson')
      start.meta.request.dataTypes = [type]
      const end = rest.at(-1)
      end.meta.stats = { [type]: { count: 1, created: 0, updated: 1, disabled: 0 } }
      const after = lines('ban-standard-full-v0.5.ndjson').find((row) => row.type === type).data
      const before = structuredClone(after)
      before.status = 'disabled'
      // A transfer may change the parent district while preserving the object's id.
      if (type !== 'district') before.districtID = '99999999-9999-4999-8999-999999999999'
      const row = {
        type,
        event: 'updated',
        data: [after, before],
        meta: lines('ban-standard-full-v0.5.ndjson').find((row) => row.type === type).meta,
      }
      const valid = validateRows([start, row, end])
      expect(valid.status, valid.stderr).toBe(0)

      before.id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      // Both states remain schema-valid; their shared identity is a stream rule.
      expect(validators().diff(row)).toBe(true)
      const invalid = validateRows([start, row, end])
      expect(invalid.status).not.toBe(0)
      expect(invalid.stderr).toContain('Updated states must have the same id')
    },
  )

  it('rejects an invalid format identifier in FULL/DIFF metadata', () => {
    const { full, diff } = validators()
    for (const [kind, validate] of [
      ['full', full],
      ['diff', diff],
    ] as const) {
      const start = structuredClone(lines('ban-standard-' + kind + '-v0.5.ndjson')[0])
      start.meta.format = 'unsupported'
      expect(validate(start)).toBe(false)
    }
  })

  it('accepts absent numbers, zero and positive integers, rejects negative/non-integer values in every state', () => {
    for (const { name, row, states, validate } of cases('address')) {
      for (const number of [undefined, 0, 1, 42]) {
        for (const state of states) {
          if (number === undefined) delete state.number
          else state.number = number
        }
        expect(validate(row), name).toBe(true)
      }
      for (const state of states)
        for (const number of [-1, -42, 0.5, '0', null]) {
          state.number = number
          expect(validate(row), name + ': ' + number).toBe(false)
          state.number = 42
        }
    }
  })

  it('allows unknown toponym coordinates but requires valid WGS84 when populated', () => {
    const point = [{ system: 'EPSG:4326', systemName: 'WGS84', x: -4.5, y: 47 }]
    for (const { name, row, states, validate } of cases('toponym')) {
      for (const coordinates of [null, point]) {
        for (const state of states) state.coordinates = structuredClone(coordinates)
        expect(validate(row), name).toBe(true)
      }
      for (const state of states)
        for (const coordinates of [
          undefined,
          {},
          [],
          [2, 48],
          [{ ...point[0], x: 181 }],
          [{ ...point[0], y: 91 }],
          [{ ...point[0], x: '2' }],
          [{ ...point[0], systemName: 'incorrect' }],
          [{ system: 'EPSG:4326', x: 2, y: 48 }],
        ]) {
          if (coordinates === undefined) delete state.coordinates
          else state.coordinates = coordinates
          expect(validate(row), name + ': ' + JSON.stringify(coordinates)).toBe(false)
          state.coordinates = structuredClone(point)
        }
    }
  })

  it('requires coordinates for every address position in FULL and every DIFF state', () => {
    for (const { name, row, states, validate } of cases('address')) {
      expect(validate(row), name).toBe(true)
      for (const state of states) {
        const coordinates = state.positions[0].coordinates
        for (const invalid of [
          null,
          [],
          [2],
          [2, 48, 0],
          [{ system: 'EPSG:2154', systemName: 'Lambert-93', x: 1, y: 2 }],
        ]) {
          state.positions[0].coordinates = invalid
          expect(validate(row), name).toBe(false)
        }
        state.positions[0].coordinates = coordinates
        const original = state.positions
        state.positions = []
        expect(validate(row)).toBe(false)
        state.positions = original
      }
    }
  })

  it('allows a null address label only and rejects absent or empty main labels', () => {
    const { full, diff } = validators()
    const rows = lines('ban-standard-full-v0.5.ndjson')
    const address = structuredClone(rows.find((row) => row.type === 'address'))
    address.data.label = null
    expect(full(address)).toBe(true)
    delete address.data.label
    expect(full(address)).toBe(false)
    for (const invalid of [[], { value: '', isoCode: 'fra' }]) {
      address.data.label = invalid
      expect(full(address)).toBe(false)
    }
    for (const type of ['district', 'toponym']) {
      const row = structuredClone(rows.find((row) => row.type === type))
      row.data.label = null
      expect(full(row)).toBe(false)
    }
    for (const row of lines('ban-standard-diff-v0.5.ndjson').slice(1, -1)) {
      for (const state of row.data) {
        state.label = null
        state.alternativeLabels = []
      }
      expect(diff(row)).toBe(true)
    }
    address.data.label = null
    delete address.data.alternativeLabels
    expect(full(address)).toBe(false)
  })

  it('documents every property occurrence, including references and identical French names', () => {
    let count = 0
    const visit = (value: any) => {
      if (!value || typeof value !== 'object') return
      for (const [key, property] of Object.entries(value.properties ?? {}) as [string, any][]) {
        expect(property.description, key).toContain(
          'Recommended French equivalent for a CNIG-inspired standard:',
        )
        expect(property.description, key).toContain('Conceptual CNIG mapping:')
        const french = property['x-i18n']?.fr?.description
        expect(french, key).toContain('Équivalent conseillé pour un Standard-FR-CNIG :')
        expect(french, key).toContain('Correspondance conceptuelle CNIG :')
        if (
          [
            'type',
            'note',
            'format',
            'count',
            'created',
            'updated',
            'disabled',
            'positions',
            'source',
            'insee',
            'interop',
            'nodeKey',
          ].includes(key)
        ) {
          expect(french, key).toContain(
            'Équivalent conseillé pour un Standard-FR-CNIG : ' + key + '.',
          )
        }
        if (key === 'coordinates')
          expect(french).toContain('Équivalent conseillé pour un Standard-FR-CNIG : coordonnees.')
        count++
      }
      for (const child of Object.values(value)) if (typeof child === 'object') visit(child)
    }
    for (const kind of ['definitions', 'full', 'diff'])
      visit(read('ban-standard-' + kind + '-v0.5.schema.json'))
    expect(count).toBe(200)
  })
})
