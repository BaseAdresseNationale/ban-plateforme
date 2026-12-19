import { readFile } from 'node:fs/promises'

import Papa from 'papaparse'
import { Pool } from 'pg'

type Row = Record<string, string>
const labels = (row: Row, name: string) =>
  Object.entries(row).flatMap(([key, value]) =>
    value && (key === name || key.startsWith(`${name}_`))
      ? [JSON.stringify({ isoCode: key === name ? 'fra' : key.slice(name.length + 1), value })]
      : [],
  )

const main = async () => {
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  const url = new URL(process.env.PG_URL || 'invalid:')
  if (
    args.length !== 4 ||
    args[0] !== '--database' ||
    args[2] !== '--user' ||
    !/^ban_reports_(demo|manual)_[a-z0-9_]+$/.test(args[1]) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    process.env.REPORT_DEMO_ENABLED !== 'true'
  ) {
    throw new Error('Explicit local demo configuration required')
  }
  const fixture = new URL(
    '../../bal-parser/src/reports/fixtures/' + 'bal-cocorico-reference.1.4.csv',
    import.meta.url,
  )
  const parsed = Papa.parse<Row>(await readFile(fixture, 'utf8'), {
    header: true,
    delimiter: ';',
    skipEmptyLines: true,
  })
  if (parsed.errors.length) throw new Error('Invalid bundled fixture')
  const pool = new Pool({ connectionString: process.env.PG_URL })
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const identity = (
        await client.query('SELECT current_database() AS database,current_user AS username')
      ).rows[0]
      if (identity.database !== args[1] || identity.username !== args[3]) {
        throw new Error('Unexpected database identity')
      }
      await client.query(`LOCK TABLE ban.district,ban.common_toponym,ban.address,
        ban.report_import IN EXCLUSIVE MODE`)
      const existing = (
        await client.query(`SELECT
        (SELECT count(*) FROM ban.district)+(SELECT count(*) FROM ban.common_toponym)
        +(SELECT count(*) FROM ban.address)+(SELECT count(*) FROM ban.report_import) AS count`)
      ).rows[0]
      if (Number(existing.count) !== 0) throw new Error('Refuse an already populated database')
      for (const row of parsed.data) {
        const meta = JSON.stringify({ insee: { cog: row.commune_insee } })
        await client.query(
          `INSERT INTO ban.district(id,labels,meta,"updateDate")
          VALUES($1,$2::jsonb[],$3::jsonb,$4)
          ON CONFLICT(id) DO UPDATE SET labels=EXCLUDED.labels`,
          [row.id_ban_commune, labels(row, 'commune_nom'), meta, row.date_der_maj],
        )
        const geometry = JSON.stringify({
          type: 'Point',
          coordinates: [Number(row.long), Number(row.lat)],
        })
        await client.query(
          `INSERT INTO ban.common_toponym
          (id,"districtID",labels,geometry,meta,"updateDate")
          VALUES($1,$2,$3::jsonb[],$4::jsonb,$5::jsonb,$6)
          ON CONFLICT(id) DO UPDATE SET labels=EXCLUDED.labels,geometry=EXCLUDED.geometry`,
          [
            row.id_ban_toponyme,
            row.id_ban_commune,
            labels(row, 'voie_nom'),
            geometry,
            meta,
            row.date_der_maj,
          ],
        )
        if (!row.id_ban_adresse) continue
        const position = JSON.stringify({ type: row.position, geometry: JSON.parse(geometry) })
        await client.query(
          `INSERT INTO ban.address
          (id,"districtID","mainCommonToponymID",number,suffix,labels,certified,positions,
            meta,"updateDate") VALUES($1,$2,$3,$4,$5,$6::jsonb[],$7,ARRAY[$8::jsonb],$9::jsonb,$10)
          ON CONFLICT(id) DO UPDATE SET positions=ban.address.positions||EXCLUDED.positions`,
          [
            row.id_ban_adresse,
            row.id_ban_commune,
            row.id_ban_toponyme,
            Number(row.numero),
            row.suffixe || null,
            labels(row, 'lieudit_complement_nom'),
            row.certification_commune === 'true',
            position,
            meta,
            row.date_der_maj,
          ],
        )
      }
      await client.query('COMMIT')
      console.log('Jeu fictif Cocorico installé : 1 commune, 16 toponymes et 21 adresses.')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } finally {
    await pool.end()
  }
}

main().catch(() => {
  console.error(
    'Initialisation refusée. Vérifiez la configuration de démo, l’identité et ' +
      'la vacuité de la base locale. Aucune réinitialisation de données n’est effectuée.',
  )
  process.exitCode = 1
})
