import path from 'node:path'
import { loadEnvFile, stderr, stdin } from 'node:process'
import { fileURLToPath } from 'node:url'

export const serviceRoot = fileURLToPath(new URL('../', import.meta.url))
export const defaultDownloadUrl =
  'https://adresse.data.gouv.fr/data/db/gazetteer/2024/gazetteer.sqlite'

export type GazetteerConfig = {
  dbPath: string
  downloadUrl: string
  downloadMode: 'ask' | 'always' | 'never'
  timeoutMs: number
  sha256?: string
  canPrompt: boolean
}

export function loadGazetteerEnvironment() {
  const envPath = path.resolve(serviceRoot, '../../.env')
  try {
    // Node preserves values already provided by the caller (CI, Docker, shell).
    loadEnvFile(envPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Impossible de charger la configuration ${envPath}.`)
    }
  }
}

export function getGazetteerConfig(
  env: NodeJS.ProcessEnv = process.env,
  interactive = Boolean(stdin.isTTY && stderr.isTTY),
): GazetteerConfig {
  const ci = Boolean(env.CI && !['false', '0'].includes(env.CI.trim().toLowerCase()))
  const canPrompt = interactive && !ci
  const downloadMode = env.GAZETTEER_DOWNLOAD_MODE?.trim() || (canPrompt ? 'ask' : 'never')
  if (!['ask', 'always', 'never'].includes(downloadMode)) {
    throw new Error('GAZETTEER_DOWNLOAD_MODE doit valoir ask, always ou never.')
  }

  const timeout = env.GAZETTEER_DOWNLOAD_TIMEOUT_MS?.trim() || '600000'
  const timeoutMs = Number(timeout)
  if (
    !/^\d+$/.test(timeout) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2 ** 31 - 1
  ) {
    throw new Error('GAZETTEER_DOWNLOAD_TIMEOUT_MS doit être un entier entre 1 et 2147483647.')
  }

  const downloadUrl = env.GAZETTEER_DOWNLOAD_URL?.trim() || defaultDownloadUrl
  let url: URL
  try {
    url = new URL(downloadUrl)
  } catch {
    throw new Error(
      'GAZETTEER_DOWNLOAD_URL doit être une URL HTTP ou HTTPS directe vers le fichier.',
    )
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(
      'GAZETTEER_DOWNLOAD_URL doit utiliser HTTP ou HTTPS, sans identifiants intégrés.',
    )
  }

  const sha256 = env.GAZETTEER_SHA256?.trim().toLowerCase() || undefined
  if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('GAZETTEER_SHA256 doit contenir exactement 64 caractères hexadécimaux.')
  }

  return {
    dbPath: path.resolve(serviceRoot, env.GAZETTEER_DB_PATH?.trim() || 'data/gazetteer.sqlite'),
    downloadUrl,
    downloadMode: downloadMode as GazetteerConfig['downloadMode'],
    timeoutMs,
    sha256,
    canPrompt,
  }
}
