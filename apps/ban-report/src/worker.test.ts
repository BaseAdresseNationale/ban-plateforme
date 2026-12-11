import { expect, it, vi } from 'vitest'

import { startReportWorker } from './worker.js'

vi.mock('@ban/prisma-client', () => {
  throw new Error('Database must not load during import')
})
it('imports the worker without connecting and rejects incomplete runtime configuration', async () => {
  vi.stubEnv('PG_URL', '')
  try {
    await expect(startReportWorker()).rejects.toThrow('configuration')
  } finally {
    vi.unstubAllEnvs()
  }
})
