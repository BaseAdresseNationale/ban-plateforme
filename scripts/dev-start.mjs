import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

export function startDevelopment(run = spawnSync, env = process.env, log = console) {
  const options = { cwd: root, env, stdio: 'inherit' }
  // Keep the terminal for the preparation; recursive parallel pnpm does not provide one.
  const preparation = run(
    process.execPath,
    ['--import', 'tsx', 'apps/old-district/src/gazetteer-cli.ts'],
    options,
  )
  if (preparation.signal) return 130
  const available = preparation.status === 0
  if (!available) {
    log.warn(
      '[old-district] Non démarré : Gazetteer indisponible. Les autres services continuent ; résultats partiels possibles, sans rattrapage automatique.',
    )
  }
  const infra = run('bash', ['scripts/dev-infra-up.sh'], options)
  if (infra.status !== 0) return infra.status ?? 1
  log.log('🚀 - Démarrage des services Node en mode dev…')
  const args = ['--recursive', '--parallel']
  if (!available) args.push('--filter', '!@ban/old-district')
  args.push('run', 'dev')
  const services = run('pnpm', args, {
    ...options,
    // Preparation has already run in the foreground. Workers must never prompt.
    env: { ...env, GAZETTEER_DOWNLOAD_MODE: 'never' },
  })
  return services.status ?? 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = startDevelopment()
}
