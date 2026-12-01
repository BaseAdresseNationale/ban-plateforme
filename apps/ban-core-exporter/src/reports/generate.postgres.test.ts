import { createHash, randomUUID } from 'node:crypto'
import { Writable } from 'node:stream'

import { Pool } from 'pg'
import { describe, expect, it } from 'vitest'

import { writeReportExport } from './generate.js'
import type { ReportExportClient } from './types.js'

const enabled = process.env.RUN_REPORT_EXPORT_POSTGRES_TESTS === '1'
const typeTable = { district: 'district_s', toponym: 'common_toponym_s', address: 'address_s' }

describe.skipIf(!enabled)('report export PostgreSQL contract', () => {
  it('scopes and orders actual proposals, including a new commune', async () => {
    const url = new URL(process.env.REPORT_EXPORT_TEST_URL ?? 'invalid:')
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.port !== '58061' ||
      url.pathname !== '/ban_reports_validation_tmp' ||
      url.username !== 'ban_reports_test'
    ) {
      throw new Error('Use the dedicated report export validation instance')
    }
    const pool = new Pool({ connectionString: url.toString(), max: 1 })
    const client = await pool.connect()
    try {
      const identity = await client.query(
        'SELECT current_database() AS database, session_user AS owner',
      )
      expect(identity.rows[0]).toEqual({
        database: 'ban_reports_validation_tmp',
        owner: 'ban_reports_test',
      })
      await client.query('BEGIN')
      await client.query("SET LOCAL statement_timeout = '10s'")
      const district = randomUUID()
      const otherDistrict = randomUUID()
      const newDistrict = randomUUID()
      const toponym = randomUUID()
      const address = randomUUID()
      const source = `export-fixture-${randomUUID()}`
      const importId = randomUUID()
      const labels = [{ isoCode: 'fra', value: 'Commune fictive export' }]
      const position = { type: 'entrance', geometry: { type: 'Point', coordinates: [2, 48] } }
      for (const [id, cog] of [
        [district, '96001'],
        [otherDistrict, '97101'],
      ]) {
        await client.query(
          `INSERT INTO ban.district(id, labels, meta, "updateDate")
          VALUES ($1, ARRAY[$2::jsonb], $3::jsonb, now())`,
          [id, JSON.stringify(labels[0]), JSON.stringify({ insee: { cog } })],
        )
      }
      await client.query(
        `INSERT INTO ban.common_toponym(id,"districtID",labels)
        VALUES ($1,$2,ARRAY[$3::jsonb])`,
        [toponym, district, JSON.stringify(labels[0])],
      )
      await client.query(
        `INSERT INTO ban.address(id,"districtID","mainCommonToponymID",
        "secondaryCommonToponymIDs",number,labels,positions)
        VALUES ($1,$2,$3,ARRAY[]::uuid[],10,ARRAY[]::jsonb[],ARRAY[$4::jsonb])`,
        [address, district, toponym, JSON.stringify(position)],
      )
      await client.query('INSERT INTO ban.report_source(id,label) VALUES ($1,$2)', [
        source,
        'Source fictive export',
      ])
      await client.query(
        `INSERT INTO ban.report_import
        (id,source_id,format,payload,payload_hash,received_at) VALUES ($1,$2,'json','[]',$3,now())`,
        [importId, source, createHash('sha256').update('[]').digest('hex')],
      )

      const ids: string[] = []
      const cases = [
        ['district', district, district, 'update', { labelChanges: { fra: 'Commune proposée' } }],
        ['toponym', toponym, district, 'update', { labelChanges: { fra: 'Toponyme proposé' } }],
        ['address', address, district, 'update', { number: 12 }],
        ['address', address, district, 'disable', {}],
        ['toponym', toponym, district, 'disable', {}],
        ['district', district, district, 'disable', {}],
        ['district', newDistrict, newDistrict, 'create', { inseeCode: '96002', labels }],
        [
          'district',
          otherDistrict,
          otherDistrict,
          'update',
          {
            labelChanges: { fra: 'Autre commune' },
          },
        ],
      ] as const
      for (const [index, [type, target, recipient, operation, changes]] of cases.entries()) {
        const id = randomUUID()
        ids.push(id)
        const current = await client.query('SELECT ban.report_current_entity($1,$2) AS value', [
          type,
          target,
        ])
        await client.query(
          `INSERT INTO ban.${typeTable[type]}
          (id,import_id,source_id,target_id,district_id,operation,status,received_at,
           changes,submitted_changes,base,proposal,input_hash)
          VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8::jsonb,$8::jsonb,$9::jsonb,$8::jsonb,$10)`,
          [
            id,
            importId,
            source,
            target,
            recipient,
            operation,
            `2026-12-01T00:00:${String(index).padStart(2, '0')}.123456Z`,
            JSON.stringify(changes),
            JSON.stringify(current.rows[0].value),
            'fixture',
          ],
        )
      }
      const lines: Record<string, unknown>[] = []
      const output = new Writable({
        write(chunk, _encoding, callback) {
          lines.push(JSON.parse(String(chunk)))
          callback()
        },
      })
      const stats = await writeReportExport(
        client as unknown as ReportExportClient,
        {
          id: randomUUID(),
          sourceId: source,
          exportType: 'diff',
          departments: ['96'],
        },
        new Date().toISOString(),
        output,
        new AbortController().signal,
      )
      expect(stats.count).toBe(7)
      const objects = lines.filter((line) => 'report' in line) as {
        report: { id: string }
        event: string
      }[]
      expect(objects.map((line) => line.report.id)).toEqual([
        ids[0],
        ids[6],
        ids[1],
        ids[2],
        ids[3],
        ids[4],
        ids[5],
      ])
      expect(objects.map((line) => line.event)).toEqual([
        'toUpdate',
        'toCreate',
        'toUpdate',
        'toUpdate',
        'toDisable',
        'toDisable',
        'toDisable',
      ])
      expect(lines.at(-1)).toMatchObject({ meta: { note: 'stream-end', stats: { count: 7 } } })
    } finally {
      await client.query('ROLLBACK')
      client.release()
      await pool.end()
    }
  }, 30_000)
})
