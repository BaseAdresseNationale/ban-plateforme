import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'

import { failReportImport } from './terminal.js'

describe('terminal import status', () => {
  it('only updates an identified unfinished request owned by the source', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] })
    const pool = { query } as unknown as Pool
    await failReportImport(pool, {
      importId: '11111111-1111-4111-8111-111111111111',
      sourceId: 'test',
    })
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("status IN ('pending','processing')"),
      ['11111111-1111-4111-8111-111111111111', 'test', expect.any(String)],
    )
    await failReportImport(pool, { importId: 'invalid' })
    expect(query).toHaveBeenCalledTimes(1)
  })
})
