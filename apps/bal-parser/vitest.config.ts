import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@ban/shared-lib': fileURLToPath(
        new URL('../../packages/shared-lib/src/index.ts', import.meta.url),
      ),
      '@ban/rabbitmq/pipeline': fileURLToPath(
        new URL('../../packages/rabbitmq/src/pipeline.ts', import.meta.url),
      ),
    },
  },
})
