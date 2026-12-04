import { randomUUID } from 'node:crypto'
import { link, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
class EnvironmentSetupError extends Error {}

const assignment = /^[\t ]*(#[\t ]*)?(?:export[\t ]+)?([A-Za-z_][A-Za-z0-9_]*)[\t ]*=[\t ]*/gm
const confidential = /PASSWORD|TOKEN|SECRET|ACCESS_KEY|(?:URI|URL)$/

function templateEntries(content, unique = true) {
  const entries = []
  let consumed = 0
  for (const match of content.matchAll(assignment)) {
    if (match.index < consumed) continue
    const optional = Boolean(match[1])
    const valueStart = match.index + match[0].length
    const quote = content[valueStart]
    let valueEnd = valueStart
    if (!optional && ['"', "'", '`'].includes(quote)) {
      valueEnd = content.indexOf(quote, valueStart + 1)
      if (valueEnd < 0)
        throw new EnvironmentSetupError('Une valeur du modèle comporte des guillemets non fermés.')
    }
    const newline = content.indexOf('\n', valueEnd)
    const end = newline < 0 ? content.length : newline + 1
    const raw = content.slice(match.index, end)
    const declaration = optional ? raw.replace(/^([\t ]*)#[\t ]*/, '$1') : raw
    const name = match[2]
    const value = parseEnv(declaration)[name]
    if (value === undefined || (unique && entries.some((entry) => entry.name === name)))
      throw new EnvironmentSetupError(`Déclaration absente ou répétée dans le modèle : ${name}.`)
    const sections = [...content.slice(0, match.index).matchAll(/^# === (.+?) ===\r?$/gm)]
    entries.push({
      name,
      value,
      optional,
      raw,
      start: match.index,
      end,
      section: sections.at(-1)?.[1] ?? 'Configuration',
    })
    consumed = end
  }
  return entries
}

function declaration(name, value) {
  // Node's dotenv parser does not unescape embedded quote delimiters.
  const candidates = [
    ...["'", '"', '`']
      .filter((quote) => !value.includes(quote))
      .map((quote) => `${name}=${quote}${value}${quote}`),
    `${name}=${value}`,
  ]
  for (const candidate of candidates) {
    const parsed = parseEnv(candidate)
    if (Object.keys(parsed).length === 1 && parsed[name] === value && !candidate.includes('\r'))
      return candidate
  }
  throw new EnvironmentSetupError(
    `La valeur de ${name} ne peut pas être représentée fidèlement au format dotenv.`,
  )
}

function connectionDefault(name, values, fallback, defaults) {
  const families = {
    PG_URI: ['PG', 'postgres'],
    PG_URL: ['PG', 'postgres'],
    MONGO_URI: ['MONGO', 'mongodb'],
    RABBIT_URL: ['RABBITMQ', 'amqp'],
  }
  const aliases = {
    PGADMIN_DEFAULT_EMAIL: 'PGADMIN_EMAIL',
    PGADMIN_EMAIL: 'PGADMIN_DEFAULT_EMAIL',
    PGADMIN_DEFAULT_PASSWORD: 'PGADMIN_PASSWORD',
    PGADMIN_PASSWORD: 'PGADMIN_DEFAULT_PASSWORD',
    EXPORT_S3_ACCESS_KEY_ID: 'RUSTFS_ACCESS_KEY',
    EXPORT_S3_SECRET_ACCESS_KEY: 'RUSTFS_SECRET_KEY',
  }
  if (aliases[name] && values[aliases[name]] && fallback === defaults[aliases[name]])
    return values[aliases[name]]
  if (
    name === 'EXPORT_S3_ENDPOINT' &&
    values.RUSTFS_API_PORT &&
    fallback === `http://localhost:${defaults.RUSTFS_API_PORT}`
  )
    return `http://localhost:${values.RUSTFS_API_PORT}`
  if (!families[name]) return fallback
  const [prefix, protocol] = families[name]
  const dependencies = ['HOST', 'PORT', 'DB', 'USER', 'PASSWORD'].map(
    (suffix) => `${prefix}_${suffix}`,
  )
  if (!dependencies.some((key) => (values[key] ?? '') !== (defaults[key] ?? ''))) return fallback
  const host = values[`${prefix}_HOST`]
  const port = values[`${prefix}_PORT`]
  if (!host || !port) return fallback
  const hostname = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const username = values[`${prefix}_USER`] ?? ''
  const password = values[`${prefix}_PASSWORD`] ?? ''
  const auth = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : ''
  const database =
    prefix === 'RABBITMQ' ? '' : `/${encodeURIComponent(values[`${prefix}_DB`] ?? '')}`
  const templateUrl = new URL(fallback)
  const pathname = prefix === 'RABBITMQ' ? templateUrl.pathname : database
  const result = `${templateUrl.protocol || `${protocol}:`}//${auth}${hostname}:${port}${pathname}${templateUrl.search}`
  try {
    new URL(result)
  } catch {
    throw new EnvironmentSetupError(
      `Impossible de calculer ${name} : vérifiez les paramètres de connexion.`,
    )
  }
  return result
}

async function snapshot(filename) {
  try {
    const stat = await lstat(filename)
    if (!stat.isFile())
      throw new EnvironmentSetupError(
        'Le fichier .env doit être un fichier régulier, sans lien symbolique.',
      )
    return { content: await readFile(filename, 'utf8') }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function save(filename, content, previous) {
  const temporary = path.join(path.dirname(filename), `.env-setup-${randomUUID()}.tmp`)
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(content)
      await file.sync()
    } finally {
      await file.close()
    }
    const current = await snapshot(filename)
    if ((current?.content ?? null) !== (previous?.content ?? null))
      throw new EnvironmentSetupError(
        'Le fichier .env a changé pendant le questionnaire. Relancez la commande.',
      )
    if (previous) await rename(temporary, filename)
    else await link(temporary, filename)
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
}

function affirmative(answer) {
  return /^(o|oui|y|yes)$/i.test(answer.trim())
}

export async function setupEnvironment({ root = projectRoot, ask, log = console.log }) {
  const template = await readFile(path.join(root, '.env.example'), 'utf8')
  const filename = path.join(root, '.env')
  const previous = await snapshot(filename)
  const entries = templateEntries(template)
  const defaults = parseEnv(template)
  const values = previous ? parseEnv(previous.content) : {}
  const supplied = new Set(Object.keys(values))
  const selected = new Map()
  const missing = entries.filter((entry) => !entry.optional && !supplied.has(entry.name))
  log(
    previous
      ? `Mise à jour de .env : ${missing.length} variable(s) obligatoire(s) manquante(s).`
      : 'Création du fichier .env à partir de .env.example.',
  )
  log('Les valeurs déjà présentes sont conservées. Les options commentées restent facultatives.')
  const mode = await ask(
    'Parcours : 1 — guidé, 2 — valeurs par défaut pour les variables manquantes [1] : ',
  )
  if (!['', '1', '2'].includes(mode.trim()))
    throw new EnvironmentSetupError('Choisissez le parcours 1 ou 2.')
  const guided = mode.trim() !== '2'
  let lastSection
  const computed =
    /^(PG_URI|PG_URL|MONGO_URI|RABBIT_URL|PGADMIN_EMAIL|PGADMIN_PASSWORD|EXPORT_S3_ACCESS_KEY_ID|EXPORT_S3_SECRET_ACCESS_KEY|EXPORT_S3_ENDPOINT)$/
  async function collect(entry) {
    if (entry.section !== lastSection) {
      log(`\n${entry.section}`)
      lastSection = entry.section
    }
    const fallback = connectionDefault(entry.name, values, entry.value, defaults)
    let value = fallback
    if (guided && !computed.test(entry.name)) {
      const secret = confidential.test(entry.name)
      const hint = fallback
        ? secret
          ? 'valeur par défaut masquée'
          : fallback
        : 'laisser vide pour ignorer'
      while (true) {
        const answer = await ask(`${entry.name} [${hint}] : `, { secret })
        value = answer === '' ? fallback : answer
        if (/(?:^|_)PORT$/.test(entry.name) && value !== '') {
          const minimum = /^(PG|MONGO|RABBITMQ|RUSTFS)_/.test(entry.name) ? 1 : 0
          if (!/^\d+$/.test(value) || Number(value) < minimum || Number(value) > 65535) {
            log(`Port invalide pour ${entry.name} : entier entre ${minimum} et 65535 attendu.`)
            continue
          }
        }
        try {
          declaration(entry.name, value)
          break
        } catch (error) {
          if (!(error instanceof EnvironmentSetupError)) throw error
          log(error.message)
        }
      }
    } else
      log(
        `${entry.name} : valeur par défaut${computed.test(entry.name) ? ' adaptée aux paramètres locaux' : ''}.`,
      )
    if (entry.optional && value === '') return
    declaration(entry.name, value)
    values[entry.name] = value
    selected.set(entry.name, value)
  }
  for (const entry of missing.filter((item) => !computed.test(item.name))) await collect(entry)
  const empty = entries.filter(
    (entry) =>
      !entry.optional &&
      supplied.has(entry.name) &&
      values[entry.name] === '' &&
      entry.value !== '',
  )
  let repair = []
  if (empty.length) {
    log(`Valeurs présentes mais vides : ${empty.map((entry) => entry.name).join(', ')}.`)
    if (affirmative(await ask('Compléter aussi ces valeurs vides ? [o/N] : '))) {
      repair = empty
      for (const entry of repair.filter((item) => !computed.test(item.name))) await collect(entry)
    }
  }
  if (guided && affirmative(await ask('Configurer des options commentées du modèle ? [o/N] : '))) {
    const optional = entries.filter((entry) => entry.optional && !supplied.has(entry.name))
    for (const section of new Set(optional.map((entry) => entry.section))) {
      if (!affirmative(await ask(`Configurer les options « ${section} » ? [o/N] : `))) continue
      for (const entry of optional.filter((entry) => entry.section === section))
        await collect(entry)
    }
  }
  for (const entry of [...missing, ...repair].filter((item) => computed.test(item.name)))
    await collect(entry)
  let content = previous?.content ?? template
  if (!previous) {
    for (const entry of [...entries].reverse()) {
      if (!selected.has(entry.name)) continue
      const newline = entry.raw.endsWith('\r\n') ? '\r\n' : entry.raw.endsWith('\n') ? '\n' : ''
      content =
        content.slice(0, entry.start) +
        declaration(entry.name, selected.get(entry.name)) +
        newline +
        content.slice(entry.end)
    }
  } else {
    for (const entry of empty.filter((item) => selected.has(item.name))) {
      const pattern = new RegExp(
        `^([\\t ]*(?:export[\\t ]+)?${entry.name}[\\t ]*=[\\t ]*)(?:''|""|\x60\x60)?[\\t ]*(#[^\\r\\n]*)?(\\r?)$`,
        'gm',
      )
      let replaced = false
      content = content.replace(pattern, (_match, _prefix, comment = '', cr) => {
        replaced = true
        return `${declaration(entry.name, selected.get(entry.name))}${comment ? ` ${comment}` : ''}${cr}`
      })
      if (!replaced)
        throw new EnvironmentSetupError(
          `Impossible de compléter ${entry.name} sans altérer sa déclaration ; modifiez-la manuellement.`,
        )
    }
    const declared = new Set(templateEntries(previous.content, false).map((entry) => entry.name))
    const additions = entries.filter(
      (entry) =>
        !supplied.has(entry.name) &&
        (selected.has(entry.name) || (entry.optional && !declared.has(entry.name))),
    )
    if (additions.length) {
      const newline = content.includes('\r\n') ? '\r\n' : '\n'
      content += `${content.endsWith('\n') || content === '' ? '' : newline}${newline}# Compléments issus de .env.example${newline}`
      let section
      for (const entry of additions) {
        if (section !== entry.section) {
          section = entry.section
          content += `${newline}# === ${section} ===${newline}`
        }
        content += `${selected.has(entry.name) ? declaration(entry.name, selected.get(entry.name)) : entry.raw.trim()}${newline}`
      }
    }
  }
  const parsed = parseEnv(content)
  for (const [name, value] of selected) {
    if (parsed[name] !== value)
      throw new EnvironmentSetupError(`Vérification dotenv impossible pour ${name}.`)
  }
  if (previous?.content === content) {
    log('Le fichier .env est déjà à jour. Aucune modification.')
    return { changed: false }
  }
  log(`\n${selected.size} valeur(s) préparée(s). Aucun service ni téléchargement ne sera lancé.`)
  if (
    !affirmative(
      await ask(`${previous ? 'Enregistrer les compléments dans' : 'Créer'} .env ? [o/N] : `),
    )
  ) {
    log('Annulé. Aucun fichier modifié.')
    return { changed: false }
  }
  await save(filename, content, previous)
  log(
    'Fichier .env enregistré. Les URI déjà présentes restent inchangées ; vérifiez leur cohérence avec les paramètres séparés.',
  )
  return { changed: true }
}

export function terminalQuestions(input = process.stdin, output = process.stdout) {
  let muted = false
  const sink = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) output.write(chunk)
      done()
    },
  })
  sink.isTTY = output.isTTY
  sink.columns = output.columns
  const readline = createInterface({ input, output: sink, terminal: true })
  const abort = new AbortController()
  readline.on('SIGINT', () => abort.abort())
  readline.on('close', () => abort.abort())
  return {
    async ask(prompt, { secret = false } = {}) {
      output.write(prompt)
      muted = secret
      try {
        return await readline.question('', { signal: abort.signal })
      } finally {
        muted = false
        if (secret) output.write('\n')
      }
    },
    close() {
      readline.close()
    },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(
      'Usage : pnpm env:setup\nAssistant interactif développeur : crée ou complète .env depuis .env.example.\nUn terminal est requis. Les secrets sont masqués ; une confirmation précède l’écriture.',
    )
  } else if (args.length || !process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(
      args.length
        ? 'Option inconnue. Utilisez --help.'
        : 'Un terminal interactif est requis. Lancez pnpm env:setup dans votre terminal de développement.',
    )
    process.exitCode = 1
  } else {
    const terminal = terminalQuestions()
    try {
      await setupEnvironment({ ask: terminal.ask })
    } catch (error) {
      const message =
        error instanceof EnvironmentSetupError
          ? error.message
          : 'Vérifiez les fichiers .env.example/.env et leurs permissions.'
      console.error(
        error.name === 'AbortError'
          ? 'Annulé. Aucun fichier enregistré.'
          : `Configuration non enregistrée. ${message}`,
      )
      process.exitCode = error.name === 'AbortError' ? 130 : 1
    } finally {
      terminal.close()
    }
  }
}
