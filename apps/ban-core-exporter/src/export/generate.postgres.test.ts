import { randomUUID } from 'node:crypto'

import { Pool } from 'pg'
import { describe, expect, it } from 'vitest'

import { reportExportLine } from '../reports/format.js'
import { reportExportQuery } from '../reports/generate.js'
import type { ReportExportRow } from '../reports/types.js'
import { diffRequestConfigs } from './diff/diff-config.js'
import { fullRequestConfigs } from './full/full-config.js'
import { getDiffObjLine, getSnapshotObjLine } from './helpers/ndjson-data-line.js'

const enabled = process.env.RUN_EXPORT_V05_POSTGRES_TESTS === '1'
const tables = { district: 'district', toponym: 'common_toponym', address: 'address' }
const first = '2026-01-01T00:00:00Z'
const changed = '2026-01-15T00:00:00Z'
const current = '2026-03-01T00:00:00Z'
const from = '2026-01-10T00:00:00Z'
const to = '2026-02-01T00:00:00Z'

describe.skipIf(!enabled)('publication 0.5 on an isolated PostgreSQL instance', () => {
  it('combines historical business states with current enrichments for every object and reports', async () => {
    const url = new URL(process.env.EXPORT_V05_TEST_URL ?? 'invalid:')
    if (
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/ban_export_validation_tmp' ||
      url.username !== 'ban_export_v05_test' ||
      !url.port
    ) {
      throw new Error('Use the dedicated publication 0.5 validation instance')
    }
    const pool = new Pool({ connectionString: url.toString(), max: 1 })
    const client = await pool.connect()
    try {
      const identity =
        await client.query(`SELECT current_database() AS database, session_user AS owner,
        shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()`)
      expect(identity.rows[0]).toEqual({
        database: 'ban_export_validation_tmp',
        owner: 'ban_export_v05_test',
        marker: 'ban-export-v05 isolated',
      })
      await client.query('BEGIN')
      await client.query("SET LOCAL statement_timeout = '10s'")
      const ids = { district: randomUUID(), toponym: randomUUID(), address: randomUUID() }
      const labels = [{ value: 'Libellé historique fictif', isoCode: 'fra' }]
      const point = {
        type: 'Point',
        coordinates: [2.123456789, 48.123456789],
        legalMapProjection: { system: 'EPSG:2154', coordinates: [700123.456, 6600123.456] },
      }
      const metadata = (key: string, cog: string) => ({
        source: 'BAL',
        insee: { cog },
        interop: { banComputedKey: key },
        dgfip: { cadastre: ['960010000A0001'] },
        laPoste: { codePostal: ['96001'], libellesAcheminement: { '96001': 'COMMUNE FICTIVE' } },
      })
      for (const type of ['district', 'toponym', 'address'] as const) {
        const table = tables[type]
        await client.query(`ALTER TABLE ban.${table} DISABLE TRIGGER test_historisation`)
        const columns =
          type === 'district'
            ? ''
            : type === 'toponym'
              ? ',"districtID",geometry'
              : ',"districtID","mainCommonToponymID","secondaryCommonToponymIDs",number,certified,positions'
        const extra =
          type === 'district'
            ? []
            : type === 'toponym'
              ? [ids.district, JSON.stringify(point)]
              : [
                  ids.district,
                  ids.toponym,
                  [],
                  10,
                  true,
                  [JSON.stringify({ type: 'entrance', geometry: point })],
                ]
        const placeholders = extra.map((_, index) => `$${index + 7}`).join(',')
        await client.query(
          `INSERT INTO ban.${table}(id,labels,meta,"updateDate",range_validity,"isActive"${columns})
          VALUES ($1,$2::jsonb[],$3::jsonb,$4,tstzrange($5,$6),true${extra.length ? ',' + placeholders : ''})`,
          [
            ids[type],
            [JSON.stringify({ value: 'Libellé courant fictif', isoCode: 'fra' })],
            JSON.stringify(metadata('courante', '96099')),
            current,
            current,
            null,
            ...extra,
          ],
        )
        for (const [start, end, key] of [
          [first, changed, 'ancienne'],
          [changed, current, 'intermediaire'],
        ]) {
          await client.query(
            `INSERT INTO ban.${table}_h(id,labels,meta,"updateDate",range_validity,"isActive"${columns})
            VALUES ($1,$2::jsonb[],$3::jsonb,$4,tstzrange($5,$6),true${extra.length ? ',' + placeholders : ''})`,
            [
              ids[type],
              [JSON.stringify(labels[0])],
              JSON.stringify(metadata(key, '96001')),
              start,
              start,
              end,
              ...extra,
            ],
          )
        }
        const fullConfig = fullRequestConfigs[type]
        const diffConfig = diffRequestConfigs[type]
        const selections: Record<string, unknown> = {
          at: from,
          from,
          to,
          district_ids: null,
          common_toponym_ids: null,
          address_ids: null,
          departements: ['96'],
        }
        const fullResult = await client.query(
          fullConfig.request,
          fullConfig.params.map((key) => selections[key]),
        )
        const fullRaw = JSON.parse(fullResult.rows[0][fullConfig.dataName])
        expect(Object.keys(fullRaw.current).sort()).toEqual(['labels', 'meta'])
        const full = getSnapshotObjLine(fullRaw)
        const diffResult = await client.query(
          diffConfig.request,
          diffConfig.params.map((key) => selections[key]),
        )
        const diff = getDiffObjLine(JSON.parse(diffResult.rows[0][diffConfig.dataName]))
        expect(full?.data.label).toEqual(labels[0])
        expect(full?.data.meta.insee.cog).toBe('96001')
        expect(full?.meta.interop?.banComputedKey).toBe('courante')
        expect(diff?.event).toBe('updated')
        expect(diff?.data[0]?.label).toEqual(labels[0])
        expect(diff?.data[0]?.meta.insee.cog).toBe('96001')
        expect(diff?.meta.interop?.banComputedKey).toBe('courante')
        expect(diff?.meta.labelAFNOR).toBe('LIBELLE COURANT FICTIF')
        for (const state of diff?.data ?? []) expect(state?.meta).not.toHaveProperty('interop')
        if (type === 'address') {
          expect(full?.data.positions[0].coordinates[1]).toMatchObject({
            system: 'EPSG:2154',
            x: 700123.46,
          })
          expect(diff?.meta).toMatchObject({
            cadastreParcelIds: ['960010000A0001'],
            postalRouting: [{ postalCode: '96001', routingLabel: 'COMMUNE FICTIVE' }],
          })
        }
      }
      const source = 'publication-v05-fixture'
      const importId = randomUUID()
      await client.query('INSERT INTO ban.report_source(id,label) VALUES ($1,$2)', [
        source,
        'Source fictive',
      ])
      await client.query(
        `INSERT INTO ban.report_import(id,source_id,format,payload,payload_hash,received_at)
        VALUES ($1,$2,'json','[]',$3,now())`,
        [importId, source, '0'.repeat(64)],
      )
      await client.query(
        `INSERT INTO ban.address_s(id,import_id,source_id,target_id,district_id,
        operation,status,changes,submitted_changes,base,proposal,input_hash,received_at)
        VALUES ($1,$2,$3,$4,$5,'update','pending','{"number":12}','{"number":12}',
          ban.report_current_entity('address',$4),'{"number":12}',$6,now())`,
        [randomUUID(), importId, source, ids.address, ids.district, '1'.repeat(64)],
      )
      const newDistrict = randomUUID()
      const proposal = {
        inseeCode: '96002',
        labels: [{ isoCode: 'fra', value: 'Commune proposée fictive' }],
      }
      await client.query(
        `INSERT INTO ban.district_s(id,import_id,source_id,target_id,district_id,
        operation,status,changes,submitted_changes,proposal,input_hash,received_at)
        VALUES ($1,$2,$3,$4,$4,'create','pending',$5::jsonb,$5::jsonb,$5::jsonb,$6,now())`,
        [randomUUID(), importId, source, newDistrict, JSON.stringify(proposal), '2'.repeat(64)],
      )
      const result = await client.query<ReportExportRow>(reportExportQuery, [
        ['96'],
        null,
        null,
        null,
        500,
      ])
      expect(result.rows).toHaveLength(2)
      const addressRow = result.rows.find((row) => row.type === 'address')!
      expect(Object.keys(addressRow.metadata_entity ?? {}).sort()).toEqual([
        'labels',
        'meta',
        'positions',
      ])
      const report = reportExportLine(addressRow, 'diff', '2026-12-09T00:00:00Z')
      expect(report.meta).toMatchObject({
        interop: { banComputedKey: 'courante' },
        postalRouting: [{ postalCode: '96001', routingLabel: 'COMMUNE FICTIVE' }],
      })
      const states = report.data as Record<string, unknown>[]
      expect(states[0]).toMatchObject({
        number: 12,
        positions: [
          { coordinates: [{ system: 'EPSG:4326' }, { system: 'EPSG:2154', x: 700123.46 }] },
        ],
      })
      expect(states[1]).toMatchObject({ number: 10 })
      const districtRow = result.rows.find((row) => row.type === 'district')!
      const created = reportExportLine(districtRow, 'full', '2026-12-09T00:00:00Z')
      expect(created.data).toMatchObject({
        id: newDistrict,
        label: { isoCode: 'fra', value: 'Commune proposée fictive' },
        meta: { insee: { cog: '96002' } },
        status: 'active',
      })
      expect(created.meta).toEqual({ labelAFNOR: 'COMMUNE PROPOSEE FICTIVE' })
    } finally {
      await client.query('ROLLBACK')
      client.release()
      await pool.end()
    }
  })
})
