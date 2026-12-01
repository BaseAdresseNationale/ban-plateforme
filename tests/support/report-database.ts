import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { Pool } from 'pg'

const fixture = (name: string) =>
  readFileSync(
    new URL(`../../apps/bal-parser/src/reports/fixtures/${name}`, import.meta.url),
    'utf8',
  )

const labels = (row: Record<string, string>, name: string) =>
  Object.entries(row).flatMap(([key, value]) =>
    value && (key === name || key.startsWith(`${name}_`))
      ? [{ isoCode: key === name ? 'fra' : key.slice(name.length + 1), value }]
      : [],
  )

const seedBal = async (pool: Pool) => {
  // The checked-in reference fixture has no quoted fields or embedded newlines.
  const [header, ...lines] = fixture('bal-cocorico-reference.1.4.csv').trim().split(/\r?\n/)
  const columns = header.split(';')
  for (const line of lines) {
    const cells = line.split(';')
    assert.equal(cells.length, columns.length)
    const row = Object.fromEntries(columns.map((key, index) => [key, cells[index]]))
    const metadata = JSON.stringify({ insee: { cog: row.commune_insee } })
    const jsonLabels = (name: string) => labels(row, name).map((value) => JSON.stringify(value))
    await pool.query(
      `INSERT INTO ban.district(id,labels,meta,"updateDate")
      VALUES($1,$2::jsonb[],$3::jsonb,$4)
      ON CONFLICT(id) DO UPDATE SET labels=EXCLUDED.labels`,
      [row.id_ban_commune, jsonLabels('commune_nom'), metadata, row.date_der_maj],
    )
    const geometry = { type: 'Point', coordinates: [Number(row.long), Number(row.lat)] }
    await pool.query(
      `INSERT INTO ban.common_toponym
      (id,"districtID",labels,geometry,meta,"updateDate")
      VALUES($1,$2,$3::jsonb[],$4::jsonb,$5::jsonb,$6)
      ON CONFLICT(id) DO UPDATE SET labels=EXCLUDED.labels,geometry=EXCLUDED.geometry`,
      [
        row.id_ban_toponyme,
        row.id_ban_commune,
        jsonLabels('voie_nom'),
        JSON.stringify(geometry),
        metadata,
        row.date_der_maj,
      ],
    )
    if (!row.id_ban_adresse) continue
    await pool.query(
      `INSERT INTO ban.address
      (id,"districtID","mainCommonToponymID",number,suffix,labels,certified,positions,meta,
        "updateDate")
      VALUES($1,$2,$3,$4,$5,$6::jsonb[],$7,ARRAY[$8::jsonb],$9::jsonb,$10)
      ON CONFLICT(id) DO UPDATE SET positions=ban.address.positions||EXCLUDED.positions`,
      [
        row.id_ban_adresse,
        row.id_ban_commune,
        row.id_ban_toponyme,
        Number(row.numero),
        row.suffixe || null,
        jsonLabels('lieudit_complement_nom'),
        row.certification_commune === 'true',
        JSON.stringify({ type: row.position, geometry }),
        metadata,
        row.date_der_maj,
      ],
    )
  }
}

/** Prepare only a verified empty fixture database; never reads an environment URL. */
export const prepareReportDatabase = async (pool: Pool): Promise<void> => {
  const identity = (
    await pool.query('SELECT current_database() AS database,current_user AS username')
  ).rows[0]
  assert.deepEqual(
    identity,
    {
      database: 'ban_reports_validation_tmp',
      username: 'ban_reports_test',
    },
    'Unexpected fixture database identity',
  )
  const existing = (
    await pool.query(
      "SELECT to_regclass('ban.address') AS business," +
        "to_regclass('ban.report_source') AS reports",
    )
  ).rows[0]
  assert.equal(existing.business, null, 'Refusing to overwrite an existing BAN schema')
  assert.equal(existing.reports, null, 'Refusing to overwrite an existing report schema')
  const schema = new URL(
    '../../apps/ban-core-writer/src/reports/reports.postgres-schema.sql',
    import.meta.url,
  )
  await pool.query(readFileSync(schema, 'utf8'))
  await seedBal(pool)
  await pool.query(
    readFileSync(
      new URL(
        '../../packages/prisma-client/prisma/migrations/0015_change_reports/migration.sql',
        import.meta.url,
      ),
      'utf8',
    ),
  )
}
