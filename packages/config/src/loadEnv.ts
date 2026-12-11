import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

// Résoudre le chemin absolu du fichier
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Charger le fichier .env depuis la racine du monorepo
dotenv.config({ path: path.resolve(__dirname, '../../../.env') })

console.log('[config] Variables chargées depuis .env')

// Définir le schéma attendu pour valider les variables d'environnement
const envSchema = z.object({
  PG_HOST: z.string(),
  PG_PORT: z.string(),
  PG_DB: z.string(),
  PG_USER: z.string(),
  PG_PASSWORD: z.string(),
  MONGO_HOST: z.string(),
  MONGO_PORT: z.string(),
  MONGO_DB: z.string(),
  MONGO_USER: z.string().optional().default(''),
  MONGO_PASSWORD: z.string().optional().default(''),
  RABBITMQ_HOST: z.string(),
  RABBITMQ_PORT: z.string(),
  RABBITMQ_USER: z.string(),
  RABBITMQ_PASSWORD: z.string(),
})

// Valider les variables d'environnement
const validatedEnv = envSchema.parse(process.env)

export const env = {
  PG: {
    host: validatedEnv.PG_HOST,
    port: parseInt(validatedEnv.PG_PORT, 10),
    db: validatedEnv.PG_DB,
    user: validatedEnv.PG_USER,
    password: validatedEnv.PG_PASSWORD,
  },
  MONGO: {
    host: validatedEnv.MONGO_HOST,
    port: parseInt(validatedEnv.MONGO_PORT, 10),
    db: validatedEnv.MONGO_DB,
    username: process.env.MONGO_USER,
    password: process.env.MONGO_PASSWORD,
  },
  RABBIT: {
    host: validatedEnv.RABBITMQ_HOST,
    port: parseInt(validatedEnv.RABBITMQ_PORT, 10),
    user: validatedEnv.RABBITMQ_USER,
    password: validatedEnv.RABBITMQ_PASSWORD,
  },
}

console.log('[config] Validation des variables réussie ✅')
