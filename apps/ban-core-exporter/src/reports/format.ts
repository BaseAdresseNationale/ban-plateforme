import type { ReportSubmission } from '@ban/shared-lib'
import { evaluateReport } from '@ban/shared-lib'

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
  const after = evaluation.proposal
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
  if (exportType === 'full') return { type: row.type, report, submission, data: after }
  const event = { create: 'toCreate', update: 'toUpdate', disable: 'toDisable' }[row.operation]
  return {
    type: row.type,
    event,
    report,
    submission,
    data: row.operation === 'update' ? [after, row.current] : [after],
  }
}
