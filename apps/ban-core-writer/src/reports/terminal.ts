import type { Pool } from 'pg'

import { reportUuid } from '@ban/shared-lib'

/** Record a terminal worker error before acknowledging its quarantine publication. */
export const failReportImport = async (pool: Pool, content: unknown) => {
  if (!content || typeof content !== 'object') return
  const message = content as Record<string, unknown>
  if (
    !reportUuid.safeParse(message.importId).success ||
    typeof message.sourceId !== 'string' ||
    !message.sourceId.length ||
    message.sourceId.length > 128
  )
    return
  await pool.query(
    `UPDATE ban.report_import SET status='error',updated_at=now(),
    errors=$3::jsonb WHERE id=$1 AND source_id=$2 AND status IN ('pending','processing')`,
    [
      message.importId,
      message.sourceId,
      JSON.stringify([
        {
          row: 0,
          code: 'writer_failed',
          message: 'Le traitement a échoué après les reprises; demande conservée pour diagnostic',
        },
      ]),
    ],
  )
}
