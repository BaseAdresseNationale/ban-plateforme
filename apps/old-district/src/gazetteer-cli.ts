import { getGazetteerConfig, loadGazetteerEnvironment } from './gazetteer-config.js'
import { preparationError, validateGazetteer } from './gazetteer-data.js'

try {
  if (process.argv.slice(2).some((arg) => arg !== '--check')) {
    throw new Error('Utilisation : gazetteer:setup [--check]')
  }
  loadGazetteerEnvironment()
  const config = getGazetteerConfig()
  try {
    await validateGazetteer(config.dbPath, config.sha256)
  } catch (error) {
    throw preparationError(config.dbPath, (error as Error).message)
  }
  console.log(`[old-district] Gazetteer prêt : ${config.dbPath}`)
} catch (error) {
  console.error(
    `[old-district] ${error instanceof Error ? error.message : 'Préparation impossible.'}`,
  )
  process.exitCode = 1
}
