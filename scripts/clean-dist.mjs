import { existsSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const project = realpathSync(process.cwd())
const workspaceDirectories = ['apps', 'packages'].map((directory) =>
  path.join(repository, directory),
)

if (
  !workspaceDirectories.includes(path.dirname(project)) ||
  !existsSync(path.join(project, 'package.json'))
) {
  console.error('Nettoyage refusé : lancer le build depuis un composant du workspace.')
  process.exitCode = 1
} else {
  // Seule la sortie compilée du composant courant est jetable.
  rmSync(path.join(project, 'dist'), { recursive: true, force: true })
}
