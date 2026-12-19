import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))
const forbidden = []

function check(directory, relative = '') {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = path.join(relative, entry.name)
    if (entry.isDirectory() && ['docs', 'schema-docs'].includes(entry.name)) continue
    if (
      /\.(test|spec)\./.test(entry.name) ||
      ['test', 'tests', '__tests__', 'fixtures', 'documentation'].includes(entry.name)
    ) {
      forbidden.push(name)
    } else if (entry.isDirectory()) {
      check(path.join(directory, entry.name), name)
    }
  }
}

for (const category of ['apps', 'packages']) {
  const directory = path.join(repository, category)
  for (const project of readdirSync(directory)) {
    const component = path.join(directory, project)
    if (!existsSync(path.join(component, 'package.json'))) continue
    if (!existsSync(path.join(component, 'dist/index.js'))) {
      forbidden.push(`${category}/${project}/dist/index.js absent`)
      continue
    }
    check(path.join(component, 'dist'), `${category}/${project}/dist`)
  }
}

if (forbidden.length) {
  console.error(`Sorties de production invalides :\n${forbidden.join('\n')}`)
  process.exitCode = 1
} else {
  console.log('Builds vérifiés : entrées présentes, aucun test ni outil de développement compilé.')
}
