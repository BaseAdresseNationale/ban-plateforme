import { defineConfig } from 'prisma/config'

// Code generation only: deliberately avoid dotenv and the developer's connection settings.
export default defineConfig({
  schema: '../prisma/schema.prisma',
})
