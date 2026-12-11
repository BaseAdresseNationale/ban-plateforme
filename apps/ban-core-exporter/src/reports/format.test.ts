import { describe, expect, it } from 'vitest'

import { reportSubmissionSchema } from '@ban/shared-lib'

import { reportExportLine } from './format.js'
import { reportExportFixture } from './test-support.js'

const snapshot = '2026-12-01T02:00:00.000Z'

describe('report export format', () => {
  it('keeps projected coordinates attached to their position type even when WGS84 coincides', () => {
    const geometry = { type: 'Point', coordinates: [166, -22] }
    const positions = ['entrance', 'building'].map((type) => ({ type, geometry }))
    const line = reportExportLine(
      reportExportFixture({
        current: { number: 3, status: 'active', labels: [], positions },
        metadata_entity: {
          positions: ['entrée', 'bâtiment'].map((type, index) => ({
            type,
            geometry: {
              ...geometry,
              legalMapProjection: {
                system: 'EPSG:3163',
                coordinates: [400000 + index, 200000 + index],
              },
            },
          })),
        },
      }),
      'full',
      snapshot,
    )
    expect(line.data).toMatchObject({
      positions: [
        { type: 'entrance', coordinates: [{ system: 'EPSG:4326' }, { x: 400000, y: 200000 }] },
        { type: 'building', coordinates: [{ system: 'EPSG:4326' }, { x: 400001, y: 200001 }] },
      ],
    })
  })

  it('uses the common object format and current metadata without modifying the importable patch', () => {
    const position = { type: 'entrance', geometry: { type: 'Point', coordinates: [166, -22] } }
    const row = reportExportFixture({
      current: { number: 3, status: 'active', labels: [], positions: [position] },
      metadata_entity: {
        labels: [{ isoCode: 'fra', value: 'Libellé courant' }],
        positions: [
          {
            ...position,
            geometry: {
              ...position.geometry,
              legalMapProjection: { system: 'EPSG:3163', coordinates: [400000.123, 200000.123] },
            },
          },
        ],
        meta: { interop: { banComputedKey: 'fixture-key' } },
      },
    })
    const line = reportExportLine(row, 'diff', snapshot)
    expect(line.meta).toEqual({
      labelAFNOR: 'LIBELLE COURANT',
      interop: { banComputedKey: 'fixture-key' },
      cadastreParcelIds: [],
      postalRouting: [],
    })
    expect(line.data).toMatchObject([
      {
        number: 1,
        label: null,
        alternativeLabels: [],
        positions: [
          {
            coordinates: [
              { system: 'EPSG:4326', systemName: 'WGS84', x: 166, y: -22 },
              {
                system: 'EPSG:3163',
                systemName: 'RGNC91-93 / Lambert NC',
                x: 400000.12,
                y: 200000.12,
              },
            ],
          },
        ],
      },
      { number: 3, label: null, alternativeLabels: [] },
    ])
    expect(line.submission.changes).toEqual({ number: 1 })
    const moved = reportExportLine(
      {
        ...row,
        changes: {
          positions: [{ ...position, geometry: { type: 'Point', coordinates: [167, -23] } }],
        },
        position_mode: 'all',
      },
      'diff',
      snapshot,
    )
    expect(moved.data).toMatchObject([
      {
        positions: [
          { coordinates: [{ system: 'EPSG:4326', systemName: 'WGS84', x: 167, y: -23 }] },
        ],
      },
      { positions: [{ coordinates: [{ system: 'EPSG:4326' }, { system: 'EPSG:3163' }] }] },
    ])
  })

  it('compares against the active snapshot and preserves unrelated changes', () => {
    const row = reportExportFixture({
      current: {
        number: 3,
        status: 'active',
        labels: [{ isoCode: 'fra', value: 'Nouveau libellé' }],
      },
    })
    const line = reportExportLine(row, 'diff', snapshot)
    expect(line).toMatchObject({
      event: 'toUpdate',
      type: 'address',
      data: [
        { number: 1, label: { isoCode: 'fra', value: 'Nouveau libellé' } },
        { number: 3, label: { isoCode: 'fra', value: 'Nouveau libellé' } },
      ],
    })
    expect(line.report).toMatchObject({
      sourceId: row.source_id,
      status: 'pending',
      storedStatus: 'pending',
      evaluatedAt: snapshot,
    })
    expect(reportSubmissionSchema.parse(line.submission)).toEqual(line.submission)
  })

  it('evaluates obsolete and conflict statuses without changing the persistent revision', () => {
    expect(
      reportExportLine(
        reportExportFixture({ current: { number: 1, status: 'active' } }),
        'full',
        snapshot,
      ).report,
    ).toMatchObject({ status: 'obsolete', revision: 1 })
    expect(
      reportExportLine(
        reportExportFixture({ current: { number: 8, status: 'active' } }),
        'full',
        snapshot,
      ).report.status,
    ).toBe('conflict')
  })

  it('does not erase a stored parent-reference conflict using only the target snapshot', () => {
    expect(
      reportExportLine(reportExportFixture({ status: 'conflict' }), 'full', snapshot).report.status,
    ).toBe('conflict')
    expect(
      reportExportLine(
        reportExportFixture({
          status: 'conflict',
          current: { number: 1, status: 'active' },
        }),
        'full',
        snapshot,
      ).report.status,
    ).toBe('obsolete')
  })

  it('keeps new objects and disabling proposals separate from applied BAN events', () => {
    const created = reportExportLine(
      reportExportFixture({
        operation: 'create',
        current: null,
        base: null,
      }),
      'diff',
      snapshot,
    )
    expect(created).toMatchObject({
      event: 'toCreate',
      data: [{ number: 1, status: 'active' }],
    })
    const disabled = reportExportLine(
      reportExportFixture({
        operation: 'disable',
        changes: {},
        current: { number: 3, status: 'active' },
      }),
      'diff',
      snapshot,
    )
    expect(disabled).toMatchObject({
      event: 'toDisable',
      data: [{ number: 3, status: 'disabled' }],
    })
    expect(reportSubmissionSchema.parse(disabled.submission).operation).toBe('disable')
  })

  it('retains the original patch for reimport rather than copying all current fields', () => {
    const line = reportExportLine(
      reportExportFixture({
        changes: { labelChanges: { eus: 'Proposamena' } },
        base: { status: 'active', labels: [{ isoCode: 'fra', value: 'Libellé' }] },
        current: { status: 'active', labels: [{ isoCode: 'fra', value: 'Libellé actuel' }] },
      }),
      'full',
      snapshot,
    )
    expect(line.submission.changes).toEqual({ labelChanges: { eus: 'Proposamena' } })
    expect(line).toMatchObject({
      data: {
        label: { isoCode: 'fra', value: 'Libellé actuel' },
        alternativeLabels: [{ isoCode: 'eus', value: 'Proposamena' }],
      },
    })
  })

  it('uses null for a missing object in a disabling conflict', () => {
    const line = reportExportLine(
      reportExportFixture({
        operation: 'disable',
        changes: {},
        current: null,
      }),
      'diff',
      snapshot,
    )
    expect(line).toMatchObject({ report: { status: 'conflict' }, data: [null] })
  })

  it('exports the original submission even when receipt discarded every contextual value', () => {
    const line = reportExportLine(
      reportExportFixture({
        changes: {},
        submitted_changes: { number: 3 },
        current: { number: 8, status: 'active' },
        status: 'obsolete',
      }),
      'full',
      snapshot,
    )
    expect(line.report.status).toBe('obsolete')
    expect(line.submission.changes).toEqual({ number: 3 })
    expect(reportSubmissionSchema.parse(line.submission)).toEqual(line.submission)
    expect(line).toMatchObject({ data: { number: 8 } })
  })
})
