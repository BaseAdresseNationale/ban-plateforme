import pg from 'pg'

// Contrôle en lecture seule avant toute modification du registre Prisma.
export async function checkPostgis(client) {
  const {
    rows: [state],
  } = await client.query(`
    SELECT
      (SELECT datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)
        FROM pg_database WHERE datname=current_database()) AS "collationMismatch",
      (SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'postgis') AS installed,
      to_regtype('public.geometry') IS NOT NULL AND
        has_schema_privilege('public', 'USAGE') AS usable,
      EXISTS (SELECT FROM pg_available_extensions WHERE name = 'postgis') AS available,
      (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`)
  if (state.collationMismatch) {
    throw new Error('Collation PostgreSQL incompatible avec le volume')
  }
  if (state.installed === 'public' && state.usable) return
  if (state.installed === null && state.available && state.superuser) return
  throw new Error('PostGIS indisponible dans public')
}

if (import.meta.main) {
  let client
  try {
    const { default: config } = await import('../prisma.config.ts')
    client = new pg.Client({
      connectionString: config.datasource.url,
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
    })
    await client.connect()
    await checkPostgis(client)
  } catch {
    console.error(
      'Contrôle préalable impossible. Vérifier PG_URL, la collation de la base et PostGIS dans public avant migration.',
    )
    process.exitCode = 1
  } finally {
    await client?.end()
  }
}
