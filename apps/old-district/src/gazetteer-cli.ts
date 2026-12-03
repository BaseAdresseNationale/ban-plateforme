import { getGazetteerConfig, loadGazetteerEnvironment } from './gazetteer-config.js'
import { prepareGazetteer } from './gazetteer-setup.js'

try {
  const args = process.argv.slice(2)
  if (
    args.some((arg) => !['--check', '--replace'].includes(arg)) ||
    (args.includes('--check') && args.includes('--replace'))
  ) {
    throw new Error('Utilisation : gazetteer:setup [--check | --replace]')
  }
  loadGazetteerEnvironment()
  const config = getGazetteerConfig()
  await prepareGazetteer(config, {
    checkOnly: args.includes('--check'),
    replace: args.includes('--replace'),
  })
  console.log(`[old-district] Gazetteer prêt : ${config.dbPath}`)
} catch (error) {
  console.error(
    `[old-district] ${error instanceof Error ? error.message : 'Préparation impossible.'}`,
  )
  process.exitCode = 1
}
