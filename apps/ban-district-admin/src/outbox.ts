import type { AdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

import { contentHash, contextSchema, referenceSchema } from './context.js'
import type { Database } from './repository.js'
import { parseRevision } from './repository.js'

export const pendingContextQuery = `
SELECT o.district_id, c.source_cog, c.reference, c.context, c.content_hash, c.revision
FROM district_admin.outbox o
JOIN district_admin.context c ON c.district_id = o.district_id
JOIN ban.district d ON d.id = c.district_id
WHERE o.rejected_at IS NULL AND d."isActive" AND d.meta->'insee'->>'cog' = c.source_cog
ORDER BY o.district_id FOR UPDATE OF o SKIP LOCKED LIMIT 1`

export class InvalidPendingContext extends Error {}

function validatedUpdate(row: Record<string, unknown>) {
  try {
    const reference = referenceSchema.parse(row.reference)
    const context = contextSchema.parse(row.context)
    if (row.content_hash !== contentHash(reference, context)) {
      throw new Error('Invalid administrative context provenance')
    }
    return parseAdministrativeContextUpdate({
      districtId: row.district_id,
      sourceCog: row.source_cog,
      reference,
      context,
      contentHash: row.content_hash,
      revision: parseRevision(row.revision),
    })
  } catch {
    // Seules les erreurs de validation locales peuvent isoler une révision.
    return undefined
  }
}

/** Une livraison tient seulement son entrée d'outbox ; les autres communes progressent. */
export function createContextOutbox(database: Database) {
  return {
    async deliverOne(publish: (update: AdministrativeContextUpdate) => Promise<void>) {
      let rejected = false
      const client = await database.connect()
      try {
        await client.query('BEGIN')
        await client.query("SET LOCAL statement_timeout = '20s'")
        const { rows } = await client.query(pendingContextQuery)
        const row = rows[0]
        if (!row) {
          await client.query('COMMIT')
          return false
        }
        const update = validatedUpdate(row)
        if (!update) {
          const result = await client.query(
            `UPDATE district_admin.outbox SET rejected_at = now()
             WHERE district_id = $1::uuid AND revision = $2 RETURNING revision`,
            [row.district_id, row.revision],
          )
          if (result.rows.length !== 1) throw new Error('Pending revision changed')
          rejected = true
        } else {
          await publish(update)
          await client.query(
            'DELETE FROM district_admin.outbox WHERE district_id = $1::uuid AND revision <= $2',
            [update.districtId, update.revision],
          )
        }
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
      if (rejected) throw new InvalidPendingContext('Invalid pending context')
      return true
    },
  }
}
