import { open, readFile, unlink } from 'node:fs/promises'
import path from 'node:path'

import { Pool } from 'pg'

import {
  provisionReportTokens,
  reportSourceConfiguration,
} from '../src/routes/change-reports/tokens.js'

const main = async () => {
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  if (
    args.length !== 4 ||
    args[0] !== '--sources' ||
    args[2] !== '--output' ||
    !path.isAbsolute(args[1]) ||
    !path.isAbsolute(args[3]) ||
    !process.env.PG_URL
  ) {
    throw new Error('Provide explicit PG_URL, --sources and --output absolute paths')
  }
  const sources = reportSourceConfiguration(JSON.parse(await readFile(args[1], 'utf8')))
  // wx prevents accidental replacement of an existing file or symlink.
  const output = await open(args[3], 'wx', 0o600)
  const pool = new Pool({ connectionString: process.env.PG_URL })
  let committed = false
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const tokens = await provisionReportTokens(client, sources)
      await output.writeFile(`${JSON.stringify(tokens, null, 2)}\n`, 'utf8')
      await output.sync()
      await client.query('COMMIT')
      committed = true
      console.log(`${tokens.length} jetons créés ; secrets dans le fichier de sortie privé.`)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } finally {
    await output.close()
    await pool.end()
    if (!committed) await unlink(args[3])
  }
}

main().catch(() => {
  // SQL and filesystem errors may contain private configuration. Do not echo them.
  console.error('Échec du provisionnement. Vérifiez la configuration et la destination dédiée.')
  process.exitCode = 1
})
