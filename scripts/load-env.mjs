import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

export function environmentExports(content, current = process.env) {
  return Object.entries(parseEnv(content))
    .filter(([name]) => !Object.hasOwn(current, name))
    .map(([name, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
        throw new Error('Nom de variable dotenv invalide.')
      return `export ${name}='${value.replaceAll("'", "'\\''")}'`
    })
    .join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(environmentExports(readFileSync(process.argv[2], 'utf8')))
}
