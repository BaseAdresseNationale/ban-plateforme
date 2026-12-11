import { expect, it, vi } from 'vitest'

import { startReportServer } from './index.js'

vi.mock('@ban/prisma-client', () => {
  throw new Error('Database must not load during import')
})
it('imports server factories without loading database or opening a listener', async () => {
  await expect(startReportServer({})).rejects.toThrow('configuration')
})
