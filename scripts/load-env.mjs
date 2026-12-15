import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

export function environmentExports(content, current = process.env, rejectConflicts = []) {
  const parsed = parseEnv(content)
  const conflicts = rejectConflicts.filter(
    (name) =>
      Object.hasOwn(current, name) && Object.hasOwn(parsed, name) && current[name] !== parsed[name],
  )
  if (conflicts.length)
    throw new Error(`Conflit entre le terminal et .env pour : ${conflicts.join(', ')}.`)
  return Object.entries(parsed)
    .filter(([name]) => !Object.hasOwn(current, name))
    .map(([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
        throw new Error('Nom de variable dotenv invalide.')
      return `export ${name}='${value.replaceAll("'", "'\\''")}'`
    })
    .join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [filename, ...rejectConflicts] = process.argv.slice(2)
  try {
    process.stdout.write(
      environmentExports(readFileSync(filename, 'utf8'), process.env, rejectConflicts),
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Chargement dotenv impossible.')
    process.exitCode = 1
  }
}
