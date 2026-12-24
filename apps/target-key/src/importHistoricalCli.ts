import { readFile } from 'node:fs/promises'

import { Pool } from 'pg'

import { applyCommuneImport, prepareHistoricalImport } from './importHistorical.js'

async function run() {
  const [file, mode, database, ...extra] = process.argv.slice(2)
  if (!file || extra.length || (mode !== undefined && (mode !== '--apply' || !database))) {
    console.error(
      'Usage: node dist/importHistoricalCli.js SNAPSHOT.json [--apply EXPECTED_DATABASE]',
    )
    process.exitCode = 1
    return
  }
  let plans: ReturnType<typeof prepareHistoricalImport>
  try {
    plans = prepareHistoricalImport(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    console.error('Instantané illisible ou structure invalide')
    process.exitCode = 1
    return
  }

  const connectionString = process.env.PG_URL
  if (mode === '--apply' && !connectionString) {
    console.error('PG_URL est requis pour appliquer l’import')
    process.exitCode = 1
    return
  }
  const pool =
    mode === '--apply' ? new Pool({ connectionString, connectionTimeoutMillis: 5000 }) : undefined
  try {
    if (pool) {
      const { rows } = await pool.query('SELECT current_database() AS database')
      if (rows[0].database !== database) {
        console.error('La base PostgreSQL ne correspond pas à la destination attendue')
        process.exitCode = 1
        return
      }
    }
    for (const plan of plans) {
      if (plan.codeCaseVariants) {
        console.warn(
          `${plan.cog} — variantes de casse pour ${plan.codeCaseVariants} code(s) de voie. La casse est ignorée dans cette commune.`,
        )
      }
      const blocked = Object.keys(plan.issues).length > 0
      const status = pool ? await applyCommuneImport(pool, plan) : blocked ? 'blocked' : 'ready'
      console.log(
        JSON.stringify({
          commune: plan.cog,
          status,
          codes: plan.codes.length,
          codeCaseVariants: plan.codeCaseVariants,
          issues: plan.issues,
        }),
      )
      if (status === 'blocked' || status === 'registry-conflict') process.exitCode = 1
    }
  } catch {
    console.error(
      'Import arrêté après un échec PostgreSQL. Rejouer le même instantané après diagnostic.',
    )
    process.exitCode = 1
  } finally {
    await pool?.end()
  }
}

await run()
