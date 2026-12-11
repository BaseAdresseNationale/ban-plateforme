import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import { Pool } from 'pg'

import { ChangeReportRepository } from '@ban/api/reports'
import type { Entity, ReportImportCommand, ReportRecord, ReportSubmission } from '@ban/shared-lib'

// Transverse import is intentional: this explicit suite verifies the real CSV-to-PostgreSQL path.
import { prepareReportDatabase } from '../../../../tests/support/report-database.js'
import { parseReportImport } from '../../../bal-parser/src/reports/parse.js'
import { persistReportBatch } from './persist.js'
import { reevaluateReports } from './reevaluate.js'

const execute = promisify(execFile)
const district = 'e2b5c142-3eb3-4d07-830a-3d1a59195dfd'
const toponym = '787ca7cf-8072-47ae-a8c6-98a62a8dd90c'
const firstAddress = '03fb190a-cf5b-4f48-a1ab-7caa4d10e157'
const renumberedAddress = 'd19b14c9-d9d0-478f-b741-c973d05c343f'
const source = 'cocorico-fixture-producer'
const receivedAt = '2026-11-17T10:00:00.000Z'
const fixture = (name: string) =>
  readFileSync(new URL(`../../../bal-parser/src/reports/fixtures/${name}`, import.meta.url), 'utf8')
const docker = async (args: string[]) =>
  (
    await execute('docker', args, {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    })
  ).stdout.trim()

const businessSnapshot = async (pool: Pool) =>
  (
    await pool.query(`SELECT jsonb_build_object(
  'districts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM ban.district d),
  'toponyms',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ban.common_toponym t),
  'addresses',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM ban.address a)) AS data`)
  ).rows[0].data

const submit = async (
  pool: Pool,
  payload: string,
  format: ReportImportCommand['format'] = 'json',
  sourceId = source,
) => {
  const repo = new ChangeReportRepository(pool)
  const command: ReportImportCommand = {
    version: 1,
    importId: randomUUID(),
    sourceId,
    format,
    payload,
    receivedAt,
  }
  await repo.createImport({ id: command.importId, sourceId, format, payload, receivedAt })
  const batch = parseReportImport(command)
  await persistReportBatch(pool, batch)
  const job = await repo.getImport(command.importId, sourceId)
  assert.ok(job)
  return { batch, job, command }
}

const findReference = async (pool: Pool, reference: string): Promise<ReportRecord> => {
  const result = await pool.query(
    'SELECT report_id FROM ban.report_reference WHERE source_id=$1 AND external_ref=$2',
    [source, reference],
  )
  assert.equal(result.rows.length, 1)
  const report = await new ChangeReportRepository(pool).get(result.rows[0].report_id)
  assert.ok(report)
  return report
}
const addressProposal = (changes: Entity, reference: string): ReportSubmission => ({
  type: 'address',
  operation: 'update',
  targetId: firstAddress,
  districtId: district,
  externalRef: reference,
  changes,
})

test('CSV Cocorico et cycle des signalements sur PostgreSQL jetable', {
  timeout: 180_000,
}, async (t) => {
  const owner = randomUUID()
  const name = `ban-report-pg-test-${owner.slice(0, 12)}`
  let container: string | undefined
  let pool: Pool | undefined
  try {
    container = await docker([
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      '--label',
      `ban.reports.test-owner=${owner}`,
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_DB=ban_reports_validation_tmp',
      '--env',
      'POSTGRES_USER=ban_reports_test',
      '--env',
      'POSTGRES_PASSWORD=ban-reports-test-only',
      'postgres:17-alpine',
    ])
    const binding = await docker(['port', container, '5432/tcp'])
    assert.match(binding, /^127\.0\.0\.1:\d+$/)
    const port = Number(binding.split(':')[1])
    pool = new Pool({
      host: '127.0.0.1',
      port,
      database: 'ban_reports_validation_tmp',
      user: 'ban_reports_test',
      password: 'ban-reports-test-only',
      connectionTimeoutMillis: 1000,
      max: 5,
    })
    let connected = false
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        await pool.query('SELECT 1')
        connected = true
        break
      } catch {
        await delay(100)
      }
    }
    assert.ok(connected, 'Dedicated PostgreSQL container did not become ready')
    const identity = (
      await pool.query('SELECT current_database() AS database,current_user AS username')
    ).rows[0]
    assert.deepEqual(identity, {
      database: 'ban_reports_validation_tmp',
      username: 'ban_reports_test',
    })
    await prepareReportDatabase(pool)
    await pool.query('INSERT INTO ban.report_source(id,label) VALUES($1,$2),($3,$4)', [
      source,
      'Producteur Cocorico fictif',
      'other-fixture-producer',
      'Autre source fictive',
    ])

    const database = pool
    const repo = new ChangeReportRepository(database)
    const initial = await businessSnapshot(database)
    let firstBatch: Awaited<ReturnType<typeof submit>>

    await t.test('importe les sept cas sans modifier les objets BAN', async () => {
      firstBatch = await submit(database, fixture('reports-cocorico.1.5.csv'), 'csv')
      assert.deepEqual(firstBatch.batch.errors, [])
      assert.equal(firstBatch.job.status, 'success')
      assert.equal(firstBatch.job.accepted, 7)
      const counts = (
        await database.query(`SELECT
        (SELECT count(*)::int FROM ban.address_s) AS addresses,
        (SELECT count(*)::int FROM ban.common_toponym_s) AS toponyms,
        (SELECT count(*)::int FROM ban.district_s) AS districts,
        (SELECT count(*)::int FROM ban.report_projection) AS projections`)
      ).rows[0]
      assert.deepEqual(counts, { addresses: 4, toponyms: 3, districts: 0, projections: 7 })
      assert.deepEqual(await businessSnapshot(database), initial)
      const created = await findReference(database, 'cocorico-report-5')
      assert.equal(created.operation, 'create')
      assert.equal(created.status, 'pending')
      assert.equal(created.sourceId, source)
      assert.equal(created.author, 'Contributeur fictif')
      assert.equal(created.reportedAt, '2026-11-17T09:00:00.000Z')
      assert.equal(created.receivedAt, receivedAt)
      assert.equal(created.proposal?.mainToponymID, '17ec2d21-8c66-4a43-921e-817fb4890123')
      assert.equal(
        (await database.query('SELECT 1 FROM ban.address WHERE id=$1', [created.targetId])).rows
          .length,
        0,
      )
      assert.ok(created.submittedChanges)
    })

    await t.test(
      'conserve les intentions originales et retire les valeurs de contexte',
      async () => {
        const report = await findReference(database, 'cocorico-report-1')
        assert.equal(report.changes.number, 3)
        assert.equal(report.changes.districtID, undefined)
        assert.equal(report.submittedChanges?.districtID, district)
        assert.equal(report.submittedChanges?.mainToponymID, toponym)
        assert.equal(report.changes.positions, undefined)
        const rename = await findReference(database, 'cocorico-report-2')
        const names = rename.proposal?.labels as { isoCode: string; value: string }[]
        assert.equal(
          names.find((label) => label.isoCode === 'fra')?.value,
          'Route de la Grande Fée',
        )
      },
    )

    await t.test('rejoue un import et ses références sans dupliquer les propositions', async () => {
      await persistReportBatch(database, firstBatch.batch)
      const retransmission = await submit(database, fixture('reports-cocorico.1.5.csv'), 'csv')
      assert.equal(retransmission.job.status, 'success')
      assert.equal(retransmission.job.accepted, 7)
      const count = await database.query('SELECT count(*)::int AS n FROM ban.change_report')
      assert.equal(count.rows[0].n, 7)
      assert.deepEqual(await businessSnapshot(database), initial)
    })

    await t.test(
      'refuse une référence réutilisée avec un contenu différent sans écrasement',
      async () => {
        const before = await findReference(database, 'cocorico-report-1')
        const submission = firstBatch.batch.reports[0]
        const changed = { ...submission, changes: { ...submission.changes, number: 44 } }
        const result = await submit(database, JSON.stringify(changed))
        assert.equal(result.job.status, 'error')
        assert.equal(result.job.accepted, 0)
        assert.equal(result.job.errors[0].code, 'external_ref_conflict')
        assert.deepEqual(await findReference(database, 'cocorico-report-1'), before)
      },
    )

    await t.test(
      'sépare les références externes de deux sources et protège le suivi des imports',
      async () => {
        const result = await submit(
          database,
          JSON.stringify(firstBatch.batch.reports[0]),
          'json',
          'other-fixture-producer',
        )
        assert.equal(result.job.accepted, 1)
        assert.equal(await repo.getImport(result.command.importId, source), null)
        const original = await findReference(database, 'cocorico-report-1')
        const records = (
          await database.query(`SELECT source_id,id FROM ban.change_report
          WHERE external_ref='cocorico-report-1' ORDER BY source_id`)
        ).rows
        assert.equal(records.length, 2)
        assert.ok(
          records.some((record) => record.id === original.id && record.source_id === source),
        )
      },
    )

    await t.test('isole les erreurs métier avec leur numéro de ligne CSV d’origine', async () => {
      const payload = [
        'id_ban_commune;id_ban_toponyme;id_ban_adresse;numero;' +
          'ban_report_operation;ban_report_external_ref',
        `${district};${toponym};${firstAddress};6;update;valid-row`,
        `${district};${toponym};${randomUUID()};7;create;invalid-new-row`,
      ].join('\n')
      const result = await submit(database, payload, 'csv')
      assert.equal(result.job.status, 'partial')
      assert.equal(result.job.accepted, 1)
      assert.equal(result.job.errors[0].row, 3)
      assert.equal(result.job.errors[0].code, 'incomplete_proposal')
    })

    await t.test('protège en SQL la proposition originale et ses métadonnées', async () => {
      const report = await findReference(database, 'cocorico-report-1')
      for (const mutation of [
        "changes='{}'::jsonb",
        "submitted_changes='{}'::jsonb",
        "author='Autre auteur'",
        "external_ref='Autre référence'",
        'base=NULL',
      ]) {
        await assert.rejects(
          database.query(`UPDATE ban.address_s SET ${mutation} WHERE id=$1`, [report.id]),
          /immutable/i,
        )
      }
      assert.deepEqual(await findReference(database, 'cocorico-report-1'), report)
    })

    await t.test('préserve les positions secondaires et les langues non concernées', async () => {
      const replacement = {
        type: 'entrance' as const,
        geometry: { type: 'Point' as const, coordinates: [2.4, 48.5] as [number, number] },
      }
      const payload = addressProposal(
        {
          positions: [replacement],
          labelChanges: { eus: 'Nom proposé' },
        },
        'main-position',
      )
      payload.positionMode = 'main'
      const submitted = await submit(database, JSON.stringify(payload))
      assert.equal(submitted.job.status, 'success')
      let report = await findReference(database, 'main-position')
      const positions = report.proposal?.positions
      assert.ok(Array.isArray(positions))
      assert.equal(positions.length, 2)
      const secondary = { type: 'logement', geometry: { type: 'Point', coordinates: [2.6, 48.7] } }
      await database.query('UPDATE ban.address SET positions[2]=$2::jsonb WHERE id=$1', [
        firstAddress,
        JSON.stringify(secondary),
      ])
      assert.ok(
        (
          await database.query(
            `SELECT 1 FROM ban.report_recheck
        WHERE type='address' AND target_id=$1`,
            [firstAddress],
          )
        ).rows.length,
      )
      await reevaluateReports(database)
      report = await findReference(database, 'main-position')
      assert.equal(report.status, 'pending')
      const proposed = report.proposal?.positions as { geometry: { coordinates: number[] } }[]
      assert.deepEqual(proposed[0], replacement)
      assert.deepEqual(proposed[1].geometry.coordinates, [2.6, 48.7])
      const names = report.proposal?.labels as { isoCode: string; value: string }[]
      assert.equal(names.find((label) => label.isoCode === 'eus')?.value, 'Nom proposé')
      assert.equal(names.find((label) => label.isoCode === 'fra')?.value, 'La voie celeste')
      assert.ok(names.find((label) => label.isoCode === 'hyl'))
      assert.ok(report.revision > 1)
    })

    await t.test(
      'devient obsolete quand la BAN satisfait la demande et garde son origine immuable',
      async () => {
        const proposal = {
          ...addressProposal({ number: 17 }, 'becomes-obsolete'),
          targetId: renumberedAddress,
        }
        await submit(database, JSON.stringify(proposal))
        const before = await findReference(database, 'becomes-obsolete')
        assert.equal(before.status, 'pending')
        await database.query('UPDATE ban.address SET number=17 WHERE id=$1', [renumberedAddress])
        await reevaluateReports(database)
        const after = await findReference(database, 'becomes-obsolete')
        assert.equal(after.status, 'obsolete')
        assert.equal(after.revision, before.revision + 1)
        assert.deepEqual(after.submittedChanges, before.submittedChanges)
        assert.deepEqual(after.changes, before.changes)
        assert.ok(
          (await database.query('SELECT 1 FROM ban.report_projection WHERE id=$1', [after.id])).rows
            .length,
        )
      },
    )

    await t.test('signale un conflit lorsque le même champ a changé différemment', async () => {
      const proposal = {
        ...addressProposal({ number: 19 }, 'becomes-conflict'),
        targetId: renumberedAddress,
      }
      await submit(database, JSON.stringify(proposal))
      await database.query('UPDATE ban.address SET number=18 WHERE id=$1', [renumberedAddress])
      await reevaluateReports(database)
      const report = await findReference(database, 'becomes-conflict')
      assert.equal(report.status, 'conflict')
      assert.equal(report.proposal?.number, 19)
      assert.equal(
        (await database.query('SELECT number FROM ban.address WHERE id=$1', [renumberedAddress]))
          .rows[0].number,
        18,
      )
    })

    await t.test('liste par commune et statut avec une pagination sans doublons', async () => {
      const expected = (
        await database.query(
          `SELECT count(*)::int AS n FROM ban.change_report
        WHERE district_id=$1 AND status='pending'`,
          [district],
        )
      ).rows[0].n
      const ids: string[] = []
      let cursor: string | undefined
      do {
        const page = await repo.list({
          communeInsee: '96001',
          status: 'pending',
          limit: 2,
          cursor,
        })
        ids.push(...page.items.map((report) => report.id))
        assert.ok(page.items.every((report) => report.districtId === district))
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      assert.equal(ids.length, expected)
      assert.equal(new Set(ids).size, ids.length)
      assert.deepEqual((await repo.list({ communeInsee: '96002', limit: 2 })).items, [])
    })
  } finally {
    await pool?.end()
    if (container) {
      const label = await docker([
        'inspect',
        '--format',
        '{{index .Config.Labels "ban.reports.test-owner"}}',
        container,
      ])
      assert.equal(label, owner, 'Refusing to remove a container not owned by this test')
      await docker(['rm', '--force', container])
    }
  }
})
