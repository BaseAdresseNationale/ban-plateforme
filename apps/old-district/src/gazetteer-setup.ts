import { createWriteStream } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { stderr, stdin } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'

import { type GazetteerConfig, defaultDownloadUrl } from './gazetteer-config.js'
import { GazetteerDataError, preparationError, validateGazetteer } from './gazetteer-data.js'

type SetupOptions = {
  checkOnly?: boolean
  replace?: boolean
  confirm?: (question: string) => Promise<boolean>
  fetch?: typeof globalThis.fetch
  log?: (message: string) => void
}

class SetupFailure extends Error {}

async function confirmDownload(question: string): Promise<boolean> {
  const prompt = createInterface({ input: stdin, output: stderr })
  const controller = new AbortController()
  prompt.once('close', () => controller.abort())
  try {
    const answer = await prompt.question(`${question} [o/N] `, { signal: controller.signal })
    return ['o', 'oui', 'y', 'yes'].includes(answer.trim().toLowerCase())
  } catch {
    return false
  } finally {
    prompt.close()
  }
}

export function downloadSourceLabel(url: string): string {
  const source = new URL(url)
  // Signed URL query strings are configuration, never log content.
  return `${source.origin}${source.pathname}`
}

async function targetVersion(file: string) {
  try {
    const { dev, ino, ctimeNs, size } = await lstat(file, { bigint: true })
    return [dev, ino, ctimeNs, size].join(':')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new SetupFailure('Le fichier Gazetteer est inaccessible. Vérifier les droits.')
  }
}

async function replaceGazetteer(
  source: string,
  target: string,
  expected: string,
  log: (message: string) => void,
) {
  // Sérialiser uniquement la vérification finale et le renommage entre préparations.
  const lock = `${target}.replace.lock`
  try {
    await mkdir(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    throw new SetupFailure(
      'Un verrou de remplacement existe déjà. Vérifier la préparation en cours.',
    )
  }
  try {
    if ((await targetVersion(target)) !== expected) {
      throw new SetupFailure(
        'La cible a changé depuis le contrôle initial. Relancer la préparation.',
      )
    }
    await rename(source, target)
  } finally {
    await rmdir(lock).catch(() =>
      log('[old-district] Avertissement : nettoyage du verrou impossible.'),
    )
  }
}

async function downloadGazetteer(
  config: GazetteerConfig,
  options: SetupOptions,
  expected?: string,
) {
  const log = options.log ?? console.log
  const signal = AbortSignal.timeout(config.timeoutMs)
  let temporaryDirectory: string | undefined
  let phase = 'préparation du dossier'
  try {
    const directory = path.dirname(config.dbPath)
    await mkdir(directory, { recursive: true })
    temporaryDirectory = await mkdtemp(path.join(directory, '.gazetteer-download-'))
    const temporaryFile = path.join(temporaryDirectory, 'gazetteer.sqlite')
    phase = 'téléchargement'
    const response = await (options.fetch ?? globalThis.fetch)(config.downloadUrl, { signal })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new SetupFailure(`Téléchargement refusé par la source (HTTP ${response.status}).`)
    }
    const length = Number(response.headers.get('content-length'))
    log(
      `[old-district] Téléchargement en cours${length > 0 ? ` : ${(length / 1_000_000).toFixed(1)} Mo annoncés` : ' (taille non annoncée)'}.`,
    )
    await pipeline(
      // Fetch uses DOM stream types; Node's adapter consumes the same web stream at runtime.
      Readable.fromWeb(response.body as unknown as ReadableStream),
      createWriteStream(temporaryFile, { flags: 'wx' }),
      { signal },
    )
    phase = 'validation'
    await validateGazetteer(temporaryFile, config.sha256)
    phase = 'installation'
    if (expected) {
      await replaceGazetteer(temporaryFile, config.dbPath, expected, log)
    } else {
      // Exclusive installation: a concurrent preparation must never be overwritten.
      try {
        await link(temporaryFile, config.dbPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        await validateGazetteer(config.dbPath, config.sha256)
      }
    }
    log(`[old-district] Gazetteer validé et installé : ${config.dbPath}`)
  } catch (error) {
    if (error instanceof SetupFailure || error instanceof GazetteerDataError) throw error
    if (signal.aborted)
      throw new SetupFailure(`Délai de téléchargement dépassé (${config.timeoutMs} ms).`)
    const code = (error as NodeJS.ErrnoException).code
    const detail =
      code && ['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOENT'].includes(code)
        ? ` (${code} : vérifier les droits et l’espace disque)`
        : ''
    throw new SetupFailure(`Échec pendant la phase de ${phase}${detail}.`)
  } finally {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true }).catch(() =>
        log('[old-district] Avertissement : nettoyage du dossier temporaire impossible.'),
      )
    }
  }
}

export async function prepareGazetteer(
  config: GazetteerConfig,
  options: SetupOptions = {},
): Promise<void> {
  try {
    const initial = options.checkOnly ? undefined : await targetVersion(config.dbPath)
    let existingError: GazetteerDataError | undefined
    try {
      await validateGazetteer(config.dbPath, config.sha256)
      if (!options.replace) return
    } catch (error) {
      if (!(error instanceof GazetteerDataError)) throw error
      existingError = error
    }
    if (options.checkOnly) {
      if (existingError) throw existingError
      return
    }
    if (existingError?.reason === 'unreadable') throw existingError
    const replace = options.replace || existingError?.reason === 'invalid'
    if (config.downloadMode === 'never') {
      throw new SetupFailure(
        `${existingError?.message ?? 'Remplacement demandé.'} Téléchargement désactivé (never).`,
      )
    }
    if (replace && !options.replace && config.downloadMode === 'always') {
      throw new SetupFailure(
        `${existingError?.message} Remplacement explicite requis : gazetteer:setup --replace.`,
      )
    }

    const log = options.log ?? console.log
    log(`[old-district] Source : ${downloadSourceLabel(config.downloadUrl)}`)
    log(`[old-district] Destination : ${config.dbPath}`)
    log(
      config.downloadUrl === defaultDownloadUrl
        ? '[old-district] Volume indicatif du millésime 2024 : environ 370 Mo.'
        : '[old-district] Volume de la source personnalisée inconnu ; téléchargement en flux, sans chargement complet en mémoire.',
    )
    if (config.downloadMode === 'ask') {
      if (!config.canPrompt)
        throw new SetupFailure(
          'Confirmation impossible en CI ou sans terminal ; aucun téléchargement effectué.',
        )
      const question = replace
        ? `${existingError?.message ?? 'Base existante.'} Télécharger et remplacer le Gazetteer ?`
        : 'Télécharger le Gazetteer manquant ?'
      if (!(await (options.confirm ?? confirmDownload)(question))) {
        throw new SetupFailure('Préparation refusée ; aucun fichier remplacé.')
      }
    }
    await downloadGazetteer(config, options, replace ? initial : undefined)
  } catch (error) {
    throw preparationError(
      config.dbPath,
      error instanceof Error ? error.message : 'Préparation impossible.',
    )
  }
}
