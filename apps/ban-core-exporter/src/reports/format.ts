import type { ReportSubmission } from '@ban/shared-lib'
import { evaluateReport } from '@ban/shared-lib'

import { toBanStandardEntity } from '../export/helpers/ban-standard-formatters.js'
import { objectPositionType } from '../export/helpers/object-coordinates.js'
import { objectMetadata } from '../export/helpers/object-metadata.js'
import type { RawEntity } from '../export/types.js'
import type { ReportExportRow } from './types.js'

const iso = (value: string | Date) => new Date(value).toISOString()

/** Proposals keep their original patch; current unrelated changes stay visible. */
export const reportExportLine = (
  row: ReportExportRow,
  exportType: 'full' | 'diff',
  evaluatedAt: string,
) => {
  const submission: ReportSubmission = {
    type: row.type,
    operation: row.operation,
    targetId: row.target_id,
    districtId: row.district_id,
    changes: row.submitted_changes ?? row.changes,
    ...(row.author === null ? {} : { author: row.author }),
    ...(row.external_ref === null ? {} : { externalRef: row.external_ref }),
    ...(row.reported_at === null ? {} : { reportedAt: iso(row.reported_at) }),
    ...(row.position_mode === null ? {} : { positionMode: row.position_mode }),
  }
  const evaluation = evaluateReport(row.current, {
    ...submission,
    changes: row.changes,
    base: row.base,
    positionMode: row.position_mode,
    status: row.status,
  })
  // The writer also checks referenced parents. A pure snapshot comparison cannot
  // clear such a conflict until the writer has revalidated those references.
  if (row.status === 'conflict' && evaluation.status === 'pending') {
    evaluation.status = 'conflict'
  }
  const metadataEntity = row.metadata_entity === undefined ? row.current : row.metadata_entity
  const record = (value: unknown): RawEntity =>
    value !== null && typeof value === 'object' ? (value as RawEntity) : {}
  const currentMeta = record(record(metadataEntity).meta)
  const samePoint = (left: RawEntity, right: RawEntity) =>
    Array.isArray(left.coordinates) &&
    Array.isArray(right.coordinates) &&
    left.coordinates.length === 2 &&
    right.coordinates.length === 2 &&
    left.coordinates.every(
      (value: unknown, index: number) => Number(value) === Number(right.coordinates[index]),
    )
  const restoreProjection = (geometry: unknown, stored: unknown) => {
    const point = record(geometry)
    const original = record(stored)
    return samePoint(point, original) && original.legalMapProjection
      ? { ...point, legalMapProjection: original.legalMapProjection }
      : geometry
  }
  const project = (state: RawEntity | null) => {
    if (state === null) return null
    const stored = record(metadataEntity)
    const positions = Array.isArray(state.positions)
      ? state.positions.map((position: RawEntity, index: number) => {
          const matches = (item: RawEntity | undefined) =>
            item !== undefined &&
            objectPositionType(item.type) === objectPositionType(position.type) &&
            samePoint(record(position.geometry), record(item.geometry))
          const matching = Array.isArray(stored.positions)
            ? matches(stored.positions[index])
              ? stored.positions[index]
              : stored.positions.find(matches)
            : undefined
          return { ...position, geometry: restoreProjection(position.geometry, matching?.geometry) }
        })
      : state.positions
    return toBanStandardEntity(
      { type: row.type, meta: { insee: { cog: row.recipient_cog } } },
      {
        ...state,
        id: row.target_id,
        meta: {
          ...currentMeta,
          ...record(state.meta),
          insee: {
            ...record(currentMeta.insee),
            ...record(record(state.meta).insee),
            ...(state.inseeCode ? { cog: state.inseeCode } : {}),
          },
        },
        ...(row.type === 'toponym'
          ? { geometry: restoreProjection(state.geometry, stored.geometry) }
          : {}),
        ...(row.type === 'address' ? { positions } : {}),
      },
    )
  }
  const after = project(evaluation.proposal)
  const meta = objectMetadata(row.type, metadataEntity ?? evaluation.proposal)
  const report = {
    id: row.id,
    sourceId: row.source_id,
    status: evaluation.status,
    storedStatus: row.status,
    evaluatedAt,
    revision: row.revision,
    author: row.author,
    externalRef: row.external_ref,
    reportedAt: row.reported_at === null ? null : iso(row.reported_at),
    receivedAt: iso(row.received_at),
    updatedAt: iso(row.updated_at),
  }
  if (exportType === 'full') return { type: row.type, report, submission, data: after, meta }
  const event = { create: 'toCreate', update: 'toUpdate', disable: 'toDisable' }[row.operation]
  return {
    type: row.type,
    event,
    report,
    submission,
    data: row.operation === 'update' ? [after, project(row.current)] : [after],
    meta,
  }
}
