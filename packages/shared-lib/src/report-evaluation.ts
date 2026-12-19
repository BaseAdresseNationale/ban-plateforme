import type { Entity, ReportRecord, ReportStatus } from './change-reports.js'
import { applyReportChanges, canonicalReportJson } from './report-proposal.js'

type Proposal = Pick<
  ReportRecord,
  'type' | 'operation' | 'targetId' | 'changes' | 'base' | 'positionMode'
> & { status?: ReportStatus }
const equal = (a: unknown, b: unknown) =>
  canonicalReportJson(a ?? null) === canonicalReportJson(b ?? null)
const languageValue = (entity: Entity | null, language: string) => {
  const labels = Array.isArray(entity?.labels) ? entity.labels : []
  return labels.find((label: { isoCode?: string }) => label.isoCode === language)?.value ?? null
}

/** Shared by the writer and snapshot exporter so status and data describe the same state. */
export const evaluateReport = (
  current: Entity | null,
  report: Proposal,
): {
  status: ReportStatus
  proposal: Entity | null
} => {
  let proposal: Entity | null =
    report.operation === 'disable'
      ? current
        ? { ...current, status: 'disabled' }
        : null
      : {
          ...applyReportChanges(current, report.changes, report.positionMode),
          id: report.targetId,
          status: 'active',
        }
  if (proposal && report.operation === 'create') {
    proposal = {
      ...proposal,
      labels: proposal.labels ?? [],
      ...(report.type === 'toponym' ? { geometry: proposal.geometry ?? null } : {}),
      ...(report.type === 'address'
        ? {
            secondaryToponymIDs: proposal.secondaryToponymIDs ?? [],
            certified: proposal.certified ?? false,
            postalCodes: proposal.postalCodes ?? [],
          }
        : {}),
    }
  }
  if (report.status === 'obsolete') return { status: 'obsolete', proposal }
  if (report.operation === 'disable') {
    return {
      status: !current ? 'conflict' : current.status === 'disabled' ? 'obsolete' : 'pending',
      proposal,
    }
  }
  if (report.operation === 'update' && (!current || current.status === 'disabled')) {
    return { status: 'conflict', proposal }
  }
  let satisfied = true
  let conflict = false
  const check = (before: unknown, now: unknown, after: unknown) => {
    if (!equal(now, after)) {
      satisfied = false
      if (!equal(now, before)) conflict = true
    }
  }
  for (const [key, desired] of Object.entries(report.changes)) {
    if (key === 'labelChanges') {
      for (const [language, text] of Object.entries(desired as Record<string, string | null>)) {
        check(languageValue(report.base, language), languageValue(current, language), text)
      }
    } else if (key === 'positions' && report.positionMode === 'main') {
      const before = Array.isArray(report.base?.positions) ? report.base.positions[0] : null
      const now = Array.isArray(current?.positions) ? current.positions[0] : null
      check(before, now, (desired as unknown[])[0])
    } else check(report.base?.[key], current?.[key], desired)
  }
  if (report.operation === 'create') {
    return {
      status: current
        ? satisfied && current.status !== 'disabled'
          ? 'obsolete'
          : 'conflict'
        : 'pending',
      proposal,
    }
  }
  return { status: satisfied ? 'obsolete' : conflict ? 'conflict' : 'pending', proposal }
}

/** Drop contextual values equal to the receipt snapshot, once only at submission. */
export const requestedReportChanges = (
  base: Entity | null,
  changes: Entity,
  positionMode?: 'main' | 'all' | null,
): Entity => {
  if (!base) return structuredClone(changes)
  const result: Entity = {}
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'labelChanges') {
      const different = Object.fromEntries(
        Object.entries(value as Record<string, string | null>).filter(
          ([language, text]) => !equal(languageValue(base, language), text),
        ),
      )
      if (Object.keys(different).length) result[key] = different
    } else if (key === 'positions' && positionMode === 'main') {
      const previous = Array.isArray(base.positions) ? base.positions[0] : null
      if (!equal(previous, (value as unknown[])[0])) result[key] = value
    } else if (!equal(base[key], value)) result[key] = value
  }
  return result
}
