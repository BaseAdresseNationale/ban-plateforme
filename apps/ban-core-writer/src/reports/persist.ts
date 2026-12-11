import { createHash, randomUUID } from 'node:crypto'

import type { Pool, PoolClient } from 'pg'

import { reportTable } from '@ban/api/reports'
import type {
  Entity,
  ParsedReportBatch,
  ReportImportError,
  ReportRecord,
  ReportSubmission,
  ReportType,
} from '@ban/shared-lib'
import {
  canonicalReportJson,
  evaluateReport,
  reportLimits,
  reportSubmissionSchema,
  reportUuid,
  requestedReportChanges,
} from '@ban/shared-lib'

class InvalidProposal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const validDate = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value))

const validateBatch = (input: unknown): ParsedReportBatch => {
  const batch = input as ParsedReportBatch
  if (
    !batch ||
    typeof batch !== 'object' ||
    batch.version !== 1 ||
    !reportUuid.safeParse(batch.importId).success ||
    typeof batch.sourceId !== 'string' ||
    !batch.sourceId.length ||
    batch.sourceId.length > 128 ||
    !validDate(batch.receivedAt) ||
    !Array.isArray(batch.reports) ||
    batch.reports.length > reportLimits.batch ||
    !Array.isArray(batch.errors) ||
    batch.errors.length > reportLimits.rows ||
    !Number.isInteger(batch.total) ||
    batch.total < batch.reports.length ||
    batch.total > reportLimits.rows ||
    (batch.reportRows !== undefined &&
      (!Array.isArray(batch.reportRows) ||
        batch.reportRows.length !== batch.reports.length ||
        batch.reportRows.some(
          (row) => !Number.isInteger(row) || row < 0 || row > reportLimits.rows + 1,
        ))) ||
    batch.errors.some(
      (error) =>
        !error ||
        !Number.isInteger(error.row) ||
        error.row < 0 ||
        error.row > reportLimits.rows + 1 ||
        typeof error.code !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(error.code) ||
        typeof error.message !== 'string' ||
        error.message.length > 512,
    )
  ) {
    throw new Error('Invalid parsed report batch')
  }
  return batch
}

export const loadReportEntity = async (client: PoolClient, type: ReportType, id: string) => {
  const { rows } = await client.query<{ entity: Entity | null }>(
    'SELECT ban.report_current_entity($1, $2::uuid) AS entity',
    [type, id],
  )
  return rows[0]?.entity ?? null
}

const createDefaults = (type: ReportType, proposal: Entity): Entity => ({
  ...proposal,
  labels: proposal.labels ?? [],
  ...(type === 'toponym' ? { geometry: proposal.geometry ?? null } : {}),
  ...(type === 'address'
    ? {
        secondaryToponymIDs: proposal.secondaryToponymIDs ?? [],
        certified: proposal.certified ?? false,
        postalCodes: proposal.postalCodes ?? [],
      }
    : {}),
})

const validateCompleteProposal = (type: ReportType, proposal: Entity) => {
  const labelCount = Array.isArray(proposal.labels) ? proposal.labels.length : 0
  if (
    (type !== 'address' && !labelCount) ||
    (type === 'district' &&
      (typeof proposal.inseeCode !== 'string' || !/^[0-9A-Z]{5}$/.test(proposal.inseeCode))) ||
    (type !== 'district' && !reportUuid.safeParse(proposal.districtID).success) ||
    (type === 'address' &&
      (!reportUuid.safeParse(proposal.mainToponymID).success ||
        !Number.isInteger(proposal.number) ||
        Number(proposal.number) < 1 ||
        !Array.isArray(proposal.positions) ||
        !proposal.positions.length))
  ) {
    throw new InvalidProposal(
      'incomplete_proposal',
      'La proposition ne décrit pas un objet complet',
    )
  }
}

const creationKey = (type: ReportType, id: string) => `${type}:${id}`

/** Parents may be active BAN objects or valid pending creations from the same producer. */
export const reportParentsAvailable = async (
  client: PoolClient,
  report: Pick<
    ReportRecord,
    'type' | 'operation' | 'targetId' | 'districtId' | 'importId' | 'sourceId'
  >,
  proposal: Entity | null,
  created = new Set<string>(),
) => {
  const available = async (type: ReportType, id: unknown) => {
    if (!reportUuid.safeParse(id).success) return false
    const uuid = id as string
    const entity = await loadReportEntity(client, type, uuid)
    if (entity?.status === 'active') return true
    if (created.has(creationKey(type, uuid))) return true
    const { rows } = await client.query(
      `SELECT 1 FROM ban.change_report
      WHERE source_id = $1 AND type = $2 AND target_id = $3
      AND operation = 'create' AND status = 'pending' LIMIT 1`,
      [report.sourceId, type, uuid],
    )
    return rows.length > 0
  }
  if (
    !(
      report.type === 'district' &&
      report.operation === 'create' &&
      report.targetId === report.districtId
    ) &&
    !(await available('district', report.districtId))
  )
    return false
  if (report.operation === 'disable' || !proposal) return true
  if (
    report.type !== 'district' &&
    proposal.districtID !== undefined &&
    !(await available('district', proposal.districtID))
  )
    return false
  if (report.type === 'address') {
    if (
      proposal.mainToponymID !== undefined &&
      !(await available('toponym', proposal.mainToponymID))
    )
      return false
    if (Array.isArray(proposal.secondaryToponymIDs)) {
      for (const id of proposal.secondaryToponymIDs) {
        if (!(await available('toponym', id))) return false
      }
    }
  }
  if (
    proposal.historicalDistrictID !== undefined &&
    proposal.historicalDistrictID !== null &&
    !(await available('district', proposal.historicalDistrictID))
  )
    return false
  return true
}

const inputHash = (submission: ReportSubmission) =>
  createHash('sha256')
    .update(
      canonicalReportJson({
        ...submission,
        author: submission.author ?? null,
        externalRef: submission.externalRef ?? null,
        reportedAt: submission.reportedAt ? new Date(submission.reportedAt).toISOString() : null,
      }),
    )
    .digest('hex')

/** Transactional registration only. No statement writes a BAN entity. */
export const persistReportBatch = async (pool: Pool, input: unknown): Promise<void> => {
  const batch = validateBatch(input)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const jobResult = await client.query<Record<string, unknown>>(
      'SELECT * FROM ban.report_import WHERE id = $1 FOR UPDATE',
      [batch.importId],
    )
    const job = jobResult.rows[0]
    if (
      !job ||
      job.source_id !== batch.sourceId ||
      new Date(job.received_at as Date).toISOString() !== new Date(batch.receivedAt).toISOString()
    ) {
      throw new Error('Parsed report batch does not match its durable import')
    }
    if (['success', 'partial', 'error'].includes(String(job.status))) {
      await client.query('COMMIT')
      return
    }

    const errors: ReportImportError[] = [...batch.errors]
    const submissions: { submission: ReportSubmission; row: number }[] = []
    batch.reports.forEach((value, index) => {
      const parsed = reportSubmissionSchema.safeParse(value)
      const row = batch.reportRows?.[index] ?? index + 1
      if (!parsed.success)
        errors.push({ row, code: 'invalid_report', message: 'Proposition invalide' })
      else submissions.push({ submission: parsed.data, row })
    })
    const order: Record<ReportType, number> = { district: 0, toponym: 1, address: 2 }
    submissions.sort((a, b) => order[a.submission.type] - order[b.submission.type])
    let accepted = 0
    const created = new Set<string>()
    for (const { submission, row } of submissions) {
      await client.query('SAVEPOINT report_group')
      try {
        const id = randomUUID()
        const hash = inputHash(submission)
        if (submission.externalRef) {
          const claim = await client.query(
            `INSERT INTO ban.report_reference
            (source_id,external_ref,report_id,type,input_hash)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (source_id,external_ref) DO NOTHING RETURNING report_id`,
            [batch.sourceId, submission.externalRef, id, submission.type, hash],
          )
          if (!claim.rows.length) {
            const existing = await client.query(
              `SELECT input_hash FROM ban.report_reference
              WHERE source_id=$1 AND external_ref=$2`,
              [batch.sourceId, submission.externalRef],
            )
            if (existing.rows[0]?.input_hash !== hash) {
              throw new InvalidProposal(
                'external_ref_conflict',
                'La référence externe désigne déjà une proposition différente',
              )
            }
            accepted++
            await client.query('RELEASE SAVEPOINT report_group')
            continue
          }
        }
        const base = await loadReportEntity(client, submission.type, submission.targetId)
        const changes = requestedReportChanges(base, submission.changes, submission.positionMode)
        const report = {
          ...submission,
          id,
          importId: batch.importId,
          sourceId: batch.sourceId,
          base,
          changes,
          positionMode: submission.positionMode ?? null,
        }
        const evaluated = evaluateReport(base, report)
        let proposal = evaluated.proposal
        if (submission.operation === 'create' && proposal) {
          proposal = createDefaults(submission.type, proposal)
          validateCompleteProposal(submission.type, proposal)
        }
        // A nonempty labelChanges patch may clear the last required label on an update.
        if (
          proposal &&
          base?.status === 'active' &&
          submission.type !== 'address' &&
          submission.operation !== 'disable' &&
          (!Array.isArray(proposal.labels) || !proposal.labels.length)
        ) {
          throw new InvalidProposal('required_label', 'Le libellé obligatoire ne peut être effacé')
        }
        if (
          evaluated.status !== 'obsolete' &&
          !(await reportParentsAvailable(client, report, proposal, created))
        ) {
          throw new InvalidProposal('invalid_parent', 'Commune ou toponyme parent indisponible')
        }
        await client.query(
          `INSERT INTO ${reportTable[submission.type]}
          (id,import_id,source_id,type,target_id,district_id,operation,status,author,
            external_ref,reported_at,received_at,changes,submitted_changes,base,proposal,
            position_mode,input_hash)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,
            $15::jsonb,$16::jsonb,$17,$18)`,
          [
            id,
            batch.importId,
            batch.sourceId,
            submission.type,
            submission.targetId,
            submission.districtId,
            submission.operation,
            evaluated.status,
            submission.author ?? null,
            submission.externalRef ?? null,
            submission.reportedAt ?? null,
            batch.receivedAt,
            JSON.stringify(changes),
            JSON.stringify(submission.changes),
            base ? JSON.stringify(base) : null,
            proposal ? JSON.stringify(proposal) : null,
            submission.positionMode ?? null,
            hash,
          ],
        )
        await client.query(
          `INSERT INTO ban.report_projection(id) VALUES ($1)
          ON CONFLICT (id) DO UPDATE SET queued_at=now()`,
          [id],
        )
        await client.query(
          `INSERT INTO ban.report_recheck(type,target_id) VALUES ($1,$2)
          ON CONFLICT DO NOTHING`,
          [submission.type, submission.targetId],
        )
        if (submission.operation === 'create' && evaluated.status === 'pending') {
          created.add(creationKey(submission.type, submission.targetId))
        }
        accepted++
        await client.query('RELEASE SAVEPOINT report_group')
      } catch (error) {
        if (!(error instanceof InvalidProposal)) throw error
        await client.query('ROLLBACK TO SAVEPOINT report_group')
        await client.query('RELEASE SAVEPOINT report_group')
        errors.push({ row, code: error.code, message: error.message })
      }
    }
    if (!accepted && !errors.length) {
      errors.push({ row: 0, code: 'empty_import', message: 'Aucun signalement à enregistrer' })
    }
    const status = errors.length ? (accepted ? 'partial' : 'error') : 'success'
    await client.query(
      `UPDATE ban.report_import SET status=$2,total=$3,accepted=$4,
      errors=$5::jsonb,updated_at=now() WHERE id=$1`,
      [
        batch.importId,
        status,
        batch.total,
        accepted,
        JSON.stringify(errors.sort((a, b) => a.row - b.row)),
      ],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
