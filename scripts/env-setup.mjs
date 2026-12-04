import { randomUUID } from 'node:crypto'
import { link, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv, styleText } from 'node:util'

import { PasswordPrompt } from '@clack/core'
import * as prompts from '@clack/prompts'
import pg from 'pg'
import { z } from 'zod'

const version = '1.0.0'
const title = "Configuration des variables d'environnement (fichier .env)"
const description = `Créez, modifiez ou complétez la configuration de votre environnement de développement.
▸ L’assistant utilise les valeurs par défaut définies dans le fichier .env.example.
▸ Il reprend les valeurs déjà renseignées dans votre fichier .env.`
const usage =
  'Utilisation ≫ [Flèches] : naviguer · [Espace] : cocher · [Entrée] : valider · [Ctrl+C] : annuler'
const cancellationHelp = 'Pour annuler à tout moment, utilisez [Ctrl+C].'
const resetHelp = '[Ctrl+R] restaure la valeur par défaut du champ et passe au suivant.'
const resetInstruction = '[Ctrl+R] pour restaurer la valeur par défaut'
const secretMask = '•'
const messages = {
  section: 'Configuration',
  unclosedQuote: 'Une valeur du modèle comporte des guillemets non fermés.',
  regularFile: 'Le fichier .env doit être un fichier régulier, sans lien symbolique.',
  concurrentEdit: 'Le fichier .env a changé pendant le questionnaire. Relancez la commande.',
  saveLocked:
    'Une autre sauvegarde est en cours ou son verrou .env.setup.lock subsiste. Vérifiez ce verrou avant de relancer la commande.',
  cleanupFailure: (filename) =>
    `Nettoyage impossible : ${path.basename(filename)} subsiste. Vérifiez ce fichier.`,
  createStart: 'Création du fichier .env à partir de .env.example.',
  guidedNotice: 'Les variables commentées dans .env.example sont ignorées.',
  modeKey: 'Parcours',
  createQuestion: 'Comment créer le fichier .env ?',
  updateQuestion: 'Comment mettre à jour le fichier .env ?',
  completeQuestion: 'Que souhaitez-vous faire avec le fichier .env ?',
  editExisting: 'Mettre à jour les valeurs',
  keepExisting: 'Conserver les valeurs déjà renseignées',
  cleanupHint: 'passer aux variables supplémentaires',
  createGuided: 'Configurer les variables',
  createDefaults: 'Utiliser les valeurs par défaut',
  guided: 'Guidé - Complet',
  guidedHint: 'consulter ou modifier tous les champs',
  partial: 'Guidé - Partiel',
  partialHint: 'compléter uniquement les variables manquantes',
  completeMissing: 'Compléter les variables manquantes avec les valeurs par défaut',
  invalidMode: 'Choisissez un parcours proposé.',
  invalidCurrent: 'valeur actuelle hors des choix proposés',
  emptyDefault: 'laisser vide pour ignorer',
  clearValue: 'laisser vide pour vider',
  repairEmpty: 'Compléter aussi ces valeurs vides ?',
  cleanupNotice:
    'Ces variables figurent dans votre fichier .env et sont absentes des déclarations actives de .env.example.\n[Espace] pour décocher · ⚠ Seules les variables cochées seront conservées après confirmation.',
  cleanupQuestion: 'Variables supplémentaires',
  unchanged: 'Le fichier .env est déjà à jour. Aucune modification.',
  save: 'Enregistrer les modifications dans',
  create: 'Créer',
  refused: 'Annulé. Aucun fichier modifié.',
  yes: 'Oui',
  no: 'Non',
  help: `Usage : pnpm env:setup [option]
Cet assistant crée ou complète le fichier .env à partir de .env.example.
Sans option, un terminal compatible ANSI est requis et une confirmation précède l’écriture.

  --help, -h              Affiche cette aide.
  --version, -v           Affiche la version du script.
  --non-interactive, -ni  Complète sans question et conserve les commentaires du fichier existant.`,
  unknownOption: 'Option inconnue. Utilisez --help.',
  terminalRequired:
    'Un terminal interactif est requis. Lancez pnpm env:setup dans votre terminal de développement.',
  ansiRequired:
    'Cette interface nécessite un terminal compatible ANSI. Lancez pnpm env:setup dans le terminal de VS Code ou un terminal équivalent.',
  fileError: 'Vérifiez les fichiers .env.example/.env et leurs permissions.',
  interrupted: 'Annulé. Aucun fichier enregistré.',
  saved: 'Fichier .env enregistré. Vérifiez la cohérence des URI avec les paramètres séparés.',
  invalidAnnotation: (name) => `Annotation @env invalide pour ${name}.`,
  invalidDeclaration: (name) => `Déclaration absente ou répétée dans le modèle : ${name}.`,
  invalidSelection: (name) => `Choisissez une valeur proposée pour ${name}.`,
  invalidBoolean: (name) => `Une valeur true ou false est attendue pour ${name}.`,
  expectedNumber: (name, type) => `${name} : ${type === 'integer' ? 'entier' : 'nombre'} attendu.`,
  outOfBounds: (name) => `${name} : valeur hors des limites définies par le modèle.`,
  invalidPort: (name, minimum) =>
    `Port invalide pour ${name} : entier entre ${minimum} et 65535 attendu.`,
  unrepresentable: (name) =>
    `La valeur de ${name} ne peut pas être représentée fidèlement au format dotenv.`,
  invalidConnection: (name) =>
    `Impossible de calculer ${name} : vérifiez les paramètres de connexion.`,
  invalidDatabase:
    'PG_DB ne peut pas être restitué fidèlement par le client PostgreSQL. Corrigez le nom de la base.',
  updateStart: (count, extras) =>
    `Mise à jour du fichier .env : ${count} variable(s) du modèle manquante(s) · ${extras} variable(s) supplémentaire(s) trouvée(s).`,
  resetApplied: (name) => `${name} : valeur par défaut restaurée.`,
  ordering: 'Les variables connues seront rangées dans l’ordre de .env.example.',
  stripComments: 'Seuls les titres de section seront conservés parmi les commentaires.',
  keepComments: 'Voulez-vous conserver les commentaires dans le fichier .env ?',
  removeComments:
    'Voulez-vous retirer les commentaires et réorganiser les sections du fichier .env ?',
  calculated: (names) => `URI calculées : ${names.join(', ')}.`,
  customConnections: (names) =>
    `URI personnalisées à vérifier après modification des paramètres : ${names.join(', ')}.`,
  preparedDefault: (name, computed) =>
    `${name} : valeur par défaut${computed ? ' adaptée aux paramètres locaux' : ''}.`,
  emptyValues: (names) => `Valeurs présentes mais vides : ${names.join(', ')}.`,
  removals: (names) => `Suppressions préparées : ${names.join(', ')}.`,
  invalidResult: (name) => `Vérification dotenv impossible pour ${name}.`,
  invalidRemoval: (name) => `Suppression impossible pour ${name}.`,
  missingValue: (name) =>
    `Aucune valeur disponible pour ${name}. Renseignez cette variable dans .env ou .env.example.`,
  summary: (count, removed) =>
    `\n${count} valeur(s) préparée(s), ${removed} suppression(s). L’assistant ne démarre aucun service et ne lance aucun téléchargement.`,
  resetField: (message) => `${message} (${resetInstruction})`,
  secretField: (message) =>
    `${message} (Valeur masquée · ${resetInstruction} · [Entrée] pour conserver)`,
  multilineField: (message) => `${message} — deux fois [Entrée] pour valider`,
  failure: (message) => `Configuration non enregistrée. ${message}`,
}

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
class EnvironmentSetupError extends Error {}
export const RESET_TO_DEFAULT = Symbol('env:reset-to-default')

const assignment = /^[\t ]*(?:export[\t ]+)?([A-Za-z_][A-Za-z0-9_]*)[\t ]*=[\t ]*/gm
const existingAssignment = /^[\t ]*(?:export[\t ]+)?([\w.-]+)[\t ]*=[\t ]*/gm
const sectionHeading = /^# === (.+?) ===\r?$/gm
const extraSection = 'Variable(s) supplémentaire(s)'
const confidential = /PASSWORD|TOKEN|SECRET|ACCESS_KEY|(?:URI|URL)$/
const connectionFamilies = {
  PG_URI: 'PG',
  PG_URL: 'PG',
  MONGO_URI: 'MONGO',
  RABBIT_URL: 'RABBITMQ',
}
const connectionParts = ['HOST', 'PORT', 'DB', 'USER', 'PASSWORD']
const derivedDefaults =
  /^(PGADMIN_EMAIL|PGADMIN_PASSWORD|EXPORT_S3_ACCESS_KEY_ID|EXPORT_S3_SECRET_ACCESS_KEY|EXPORT_S3_ENDPOINT)$/

const metadataSchema = z
  .object({
    type: z.enum(['text', 'password', 'number', 'integer', 'boolean', 'select']).optional(),
    required: z.boolean().optional(),
    options: z
      .array(
        z.union([
          z.string().min(1),
          z
            .object({
              value: z.string().min(1),
              label: z.string().optional(),
              hint: z.string().optional(),
            })
            .strict(),
        ]),
      )
      .nonempty()
      .optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
  })
  .strict()
  .refine((metadata) => {
    const numeric = ['number', 'integer'].includes(metadata.type)
    if (!numeric && (metadata.min !== undefined || metadata.max !== undefined)) return false
    if (metadata.min !== undefined && metadata.max !== undefined && metadata.min > metadata.max)
      return false
    if (metadata.type !== 'select') return metadata.options === undefined
    if (!metadata.options) return false
    const values = metadata.options.map((option) =>
      typeof option === 'string' ? option : option.value,
    )
    return new Set(values).size === values.length
  })

function promptMetadata(content, start, name) {
  const previousLine = content.slice(0, start).trimEnd().split(/\r?\n/).at(-1)
  const annotation = previousLine?.match(/^[\t ]*#[\t ]*@env[\t ]+(.+)$/)
  if (!annotation) return {}
  try {
    return metadataSchema.parse(JSON.parse(annotation[1]))
  } catch {
    throw new EnvironmentSetupError(messages.invalidAnnotation(name))
  }
}

function templateEntries(content, { unique = true, metadata = true } = {}) {
  const entries = []
  let consumed = 0
  let section = null
  for (const match of content.matchAll(unique ? assignment : existingAssignment)) {
    if (match.index < consumed) continue
    const headings = [...content.slice(consumed, match.index).matchAll(sectionHeading)]
    section = headings.at(-1)?.[1] ?? section
    const valueStart = match.index + match[0].length
    const quote = content[valueStart]
    let valueEnd = valueStart
    if (['"', "'", '`'].includes(quote)) {
      valueEnd = content.indexOf(quote, valueStart + 1)
      if (valueEnd < 0) throw new EnvironmentSetupError(messages.unclosedQuote)
    }
    const newline = content.indexOf('\n', valueEnd)
    const end = newline < 0 ? content.length : newline + 1
    const raw = content.slice(match.index, end)
    const tail = content.slice(['"', "'", '`'].includes(quote) ? valueEnd + 1 : valueStart, end)
    const comment = tail.match(/[\t ]*#[^\r\n]*/)?.[0] ?? ''
    const name = match[1]
    const value = parseEnv(raw)[name]
    if (value === undefined || (unique && entries.some((entry) => entry.name === name)))
      throw new EnvironmentSetupError(messages.invalidDeclaration(name))
    entries.push({
      name,
      value,
      raw,
      prefix: raw.match(/^[\t ]*(?:export[\t ]+)?/)[0],
      comment,
      start: match.index,
      end,
      section,
      metadata: metadata ? promptMetadata(content, match.index, name) : {},
    })
    consumed = end
  }
  return entries
}

function validateValue(entry, value) {
  const { type, min, max, options, required } = entry.metadata
  if (!value.trim()) return required ? messages.missingValue(entry.name) : undefined
  if (
    type === 'select' &&
    !options.some((option) => (typeof option === 'string' ? option : option.value) === value)
  )
    return messages.invalidSelection(entry.name)
  if (type === 'boolean' && !['true', 'false'].includes(value))
    return messages.invalidBoolean(entry.name)
  if (['number', 'integer'].includes(type)) {
    const number = Number(value)
    if (
      !value.trim() ||
      !Number.isFinite(number) ||
      (type === 'integer' && !Number.isInteger(number))
    )
      return messages.expectedNumber(entry.name, type)
    if ((min !== undefined && number < min) || (max !== undefined && number > max))
      return messages.outOfBounds(entry.name)
  }
  if (/(?:^|_)PORT$/.test(entry.name) && value !== '') {
    const minimum = /^(PG|MONGO|RABBITMQ|RUSTFS)_/.test(entry.name) ? 1 : 0
    if (!/^\d+$/.test(value) || Number(value) < minimum || Number(value) > 65535)
      return messages.invalidPort(entry.name, minimum)
  }
}

function declaration(name, value) {
  const unquoted = `${name}=${value}`
  // Node's dotenv parser does not unescape embedded quote delimiters.
  const candidates = [
    ...(!/[\s#$'"`\\]/.test(value) ? [unquoted] : []),
    ...["'", '"', '`']
      .filter((quote) => !value.includes(quote))
      .map((quote) => `${name}=${quote}${value}${quote}`),
    unquoted,
  ]
  for (const candidate of candidates) {
    const parsed = parseEnv(candidate)
    if (Object.keys(parsed).length === 1 && parsed[name] === value && !candidate.includes('\r'))
      return candidate
  }
  throw new EnvironmentSetupError(messages.unrepresentable(name))
}

function connectionDefault(name, values, fallback, defaults) {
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
  if (!Object.hasOwn(connectionFamilies, name)) return fallback
  const prefix = connectionFamilies[name]
  if (
    !connectionParts.some(
      (part) => (values[`${prefix}_${part}`] ?? '') !== (defaults[`${prefix}_${part}`] ?? ''),
    )
  )
    return fallback
  const host = values[`${prefix}_HOST`]
  const port = values[`${prefix}_PORT`]
  if (!host || !port) return fallback
  if (/[/?#@\\%\s]/.test(host)) throw new EnvironmentSetupError(messages.invalidConnection(name))
  const hostname = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const username = values[`${prefix}_USER`] ?? ''
  const password = values[`${prefix}_PASSWORD`] ?? ''
  const auth = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : ''
  const databaseName = values[`${prefix}_DB`] ?? ''
  const database =
    prefix === 'RABBITMQ'
      ? ''
      : `/${prefix === 'PG' ? encodeURI(databaseName).replaceAll('?', '%3F').replaceAll('#', '%23') : encodeURIComponent(databaseName)}`
  try {
    const templateUrl = new URL(fallback)
    const pathname = prefix === 'RABBITMQ' ? templateUrl.pathname : database
    const result = `${templateUrl.protocol}//${auth}${hostname}:${port}${pathname}${templateUrl.search}${templateUrl.hash}`
    new URL(result)
    if (
      prefix === 'PG' &&
      new pg.Client({ connectionString: result }).connectionParameters.database !== databaseName
    )
      throw new EnvironmentSetupError(messages.invalidDatabase)
    return result
  } catch (error) {
    if (error instanceof EnvironmentSetupError) throw error
    throw new EnvironmentSetupError(messages.invalidConnection(name))
  }
}

function appendToSection(block, addition, newline) {
  if (!addition) return block
  const separator = block.match(/(?:\r?\n)(?:[\t ]*\r?\n)+$/)?.[0]
  if (!separator) return block + (block && !block.endsWith('\n') ? newline : '') + addition
  const position = block.length - separator.length + (separator.startsWith('\r\n') ? 2 : 1)
  return (
    block.slice(0, position) +
    addition +
    (addition.endsWith('\n') ? '' : newline) +
    block.slice(position)
  )
}

function updateEnvironmentFile(
  content,
  entries,
  selected,
  existing,
  removed,
  preserveLayout = false,
) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const existingNames = new Set(existing.map(({ name }) => name))
  for (const { name, raw, start, end, prefix, comment } of [...existing].reverse()) {
    if (!removed.has(name) && !selected.has(name)) continue
    const lineEnd = raw.match(/\r?\n$/)?.[0] ?? ''
    const replacement = removed.has(name)
      ? ''
      : prefix + declaration(name, selected.get(name)) + comment + lineEnd
    content = content.slice(0, start) + replacement + content.slice(end)
  }
  let section = preserveLayout ? null : (existing.at(-1)?.section ?? null)
  function append(addition) {
    content = preserveLayout
      ? content + (content && !content.endsWith('\n') ? newline : '') + addition
      : appendToSection(content, addition, newline)
  }
  for (const entry of entries) {
    if (existingNames.has(entry.name) || !selected.has(entry.name)) continue
    const line = declaration(entry.name, selected.get(entry.name)) + newline
    if (entry.section !== null && entry.section !== section) {
      section = entry.section
      append(`${newline}# === ${section} ===${newline}`)
    }
    append(line)
  }
  return content
}

function orderDeclarations(content, entries) {
  const known = new Map(entries.map(({ name, section }, index) => [name, { section, index }]))
  const declarations = templateEntries(content, { unique: false, metadata: false })
  const headings = [...content.matchAll(sectionHeading)].filter(
    ({ index }) => !declarations.some(({ start, end }) => start < index && index < end),
  )
  const populated = new Set(
    declarations.map(({ name }) => (known.has(name) ? known.get(name).section : extraSection)),
  )
  let lastIndex = -1
  let hasExtras = false
  const alreadyOrdered = declarations.every(({ name, section }) => {
    const target = known.get(name)
    if (!target) {
      hasExtras = true
      return section === extraSection
    }
    if (hasExtras || target.section !== section || target.index < lastIndex) return false
    lastIndex = target.index
    return true
  })
  const extraHeadings = headings.filter((heading) => heading[1] === extraSection)
  if (
    alreadyOrdered &&
    headings.every((heading) => populated.has(heading[1])) &&
    new Set(headings.map((heading) => heading[1])).size === headings.length &&
    extraHeadings.length === (hasExtras ? 1 : 0) &&
    (!hasExtras || headings.at(-1)?.[1] === extraSection)
  )
    return content

  const sections = new Map()
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const chunks = new Map()
  let extras = ''
  for (const [index, heading] of [null, ...headings].entries()) {
    let position = (heading?.index ?? 0) + (heading?.[0].length ?? 0)
    if (heading && content[position] === '\n') position++
    const end = headings[index]?.index ?? content.length
    let remaining = ''
    for (const entry of declarations.filter(({ start }) => position <= start && start < end)) {
      const gap = content.slice(position, entry.start)
      const comment = gap.match(/(?:^[\t ]*#[^\r\n]*\r?\n)+(?![\s\S])/m)?.[0] ?? ''
      remaining += gap.slice(0, gap.length - comment.length)
      if (known.has(entry.name)) {
        const lines = chunks.get(entry.name) ?? []
        lines.push(comment + entry.raw)
        chunks.set(entry.name, lines)
      } else {
        extras = appendToSection(extras, comment + entry.raw, newline)
      }
      position = entry.end
    }
    const section = heading?.[1] ?? null
    sections.set(
      section,
      appendToSection(
        sections.get(section) ?? '',
        remaining + content.slice(position, end),
        newline,
      ),
    )
  }
  const ordered = new Map([[null, '']])
  for (const { name, section } of entries) {
    for (const chunk of chunks.get(name) ?? []) {
      ordered.set(section, appendToSection(ordered.get(section) ?? '', chunk, newline))
    }
  }
  for (const [section, body] of sections) {
    if (section === extraSection) continue
    const destination = populated.has(section) ? section : null
    ordered.set(destination, appendToSection(ordered.get(destination) ?? '', body, newline))
  }
  const extraComments = sections.get(extraSection) ?? ''
  if (extras) ordered.set(extraSection, appendToSection(extraComments, extras, newline))
  else if (extraComments.trim()) {
    const last = [...ordered.keys()].at(-1)
    ordered.set(last, appendToSection(ordered.get(last), extraComments, newline))
  }
  return [...ordered].reduce((file, [section, body]) => {
    if (section === null) return body
    const separator =
      !file || file.endsWith(newline.repeat(2))
        ? ''
        : file.endsWith(newline)
          ? newline
          : newline.repeat(2)
    return `${file}${separator}# === ${section} ===${newline}${body}`
  }, '')
}

function withoutComments(content) {
  const stripLines = (text) =>
    text.replace(/^[\t ]*#[^\r\n]*(?:\r?\n|$)/gm, (line) =>
      /^# === .+? ===(?:\r?\n)?$/.test(line) ? line : '',
    )
  let result = ''
  let position = 0
  for (const { raw, start, end, comment } of templateEntries(content, {
    unique: false,
    metadata: false,
  })) {
    result += stripLines(content.slice(position, start))
    if (comment) {
      const lineEnd = raw.match(/\r?\n$/)?.[0] ?? ''
      result += raw.slice(0, raw.length - lineEnd.length - comment.length).trimEnd() + lineEnd
    } else result += raw
    position = end
  }
  return result + stripLines(content.slice(position))
}

function formatSectionSpacing(content) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = []
  function appendOutsideValues(text) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      if (lines.length && /^# === .+? ===$/.test(line)) lines.push('')
      lines.push(line)
    }
  }
  let position = 0
  for (const { raw, start, end } of templateEntries(content, { unique: false, metadata: false })) {
    appendOutsideValues(content.slice(position, start))
    lines.push(raw.replace(/\r?\n$/, ''))
    position = end
  }
  appendOutsideValues(content.slice(position))
  return lines.length ? lines.join(newline) + newline : ''
}

async function snapshot(filename) {
  try {
    const stat = await lstat(filename)
    if (!stat.isFile()) throw new EnvironmentSetupError(messages.regularFile)
    return { content: await readFile(filename, 'utf8') }
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function save(filename, content, previous, log) {
  const temporary = path.join(path.dirname(filename), `.env-setup-${randomUUID()}.tmp`)
  const lockname = `${filename}.setup.lock`
  let lock
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(content)
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      lock = await open(lockname, 'wx', 0o600)
    } catch (error) {
      if (error.code === 'EEXIST') throw new EnvironmentSetupError(messages.saveLocked)
      throw error
    }
    const current = await snapshot(filename)
    if ((current?.content ?? null) !== (previous?.content ?? null))
      throw new EnvironmentSetupError(messages.concurrentEdit)
    if (previous) await rename(temporary, filename)
    else await link(temporary, filename)
  } finally {
    if (lock) await lock.close().catch(() => log(messages.cleanupFailure(lockname)))
    for (const residual of lock ? [temporary, lockname] : [temporary]) {
      await unlink(residual).catch((error) => {
        if (error.code !== 'ENOENT') log(messages.cleanupFailure(residual))
      })
    }
  }
}

export async function setupEnvironment({
  root = projectRoot,
  ask,
  log = console.log,
  nonInteractive = false,
}) {
  const template = await readFile(path.join(root, '.env.example'), 'utf8')
  const filename = path.join(root, '.env')
  const previous = await snapshot(filename)
  const entries = templateEntries(template)
  const defaults = parseEnv(template)
  const initialValues = parseEnv(previous?.content ?? '')
  const values = Object.assign(Object.create(null), initialValues)
  const existing = previous
    ? templateEntries(previous.content, { unique: false, metadata: false })
    : []
  const supplied = new Set(Object.keys(values))
  const selected = new Map()
  const missing = entries.filter((entry) => !supplied.has(entry.name))
  const activeNames = new Set(entries.map(({ name }) => name))
  const unknown = [...new Set(existing.map(({ name }) => name))].filter(
    (name) => supplied.has(name) && !activeNames.has(name),
  )
  log(previous ? messages.updateStart(missing.length, unknown.length) : messages.createStart)
  if (!nonInteractive) log(messages.guidedNotice)
  let choice = nonInteractive ? '2' : '1'
  if (!nonInteractive && previous && !missing.length) {
    choice = await ask(messages.modeKey, {
      type: 'select',
      message: messages.completeQuestion,
      options: [
        { value: '1', label: messages.editExisting },
        {
          value: '4',
          label: messages.keepExisting,
          hint: unknown.length ? messages.cleanupHint : undefined,
        },
      ],
      initialValue: '4',
    })
    if (!['1', '4'].includes(choice)) throw new EnvironmentSetupError(messages.invalidMode)
  } else if (!nonInteractive && missing.length) {
    const modes = previous
      ? [{ value: '1', label: messages.guided, hint: messages.guidedHint }]
      : [{ value: '1', label: messages.createGuided }]
    if (previous && missing.length < entries.length) {
      modes.push({ value: '3', label: messages.partial, hint: messages.partialHint })
    }
    modes.push({ value: '2', label: previous ? messages.completeMissing : messages.createDefaults })
    const mode = await ask(messages.modeKey, {
      type: 'select',
      message: previous ? messages.updateQuestion : messages.createQuestion,
      options: modes,
      initialValue: choice,
    })
    choice = mode.trim() || choice
    if (!modes.some(({ value }) => value === choice))
      throw new EnvironmentSetupError(messages.invalidMode)
  }
  const guided = choice !== '2'
  const complete = choice === '1'
  async function confirm(message, initialValue = false) {
    return ask(message, { type: 'confirm', initialValue })
  }
  async function collect(entry, prompt = guided) {
    const present = supplied.has(entry.name)
    const followsDefault =
      derivedDefaults.test(entry.name) &&
      initialValues[entry.name] ===
        connectionDefault(entry.name, initialValues, entry.value, defaults)
    const fallback =
      prompt && present && !followsDefault
        ? initialValues[entry.name]
        : connectionDefault(entry.name, values, entry.value, defaults)
    let value = fallback
    if (prompt) {
      const secret = confidential.test(entry.name) || entry.metadata.type === 'password'
      while (true) {
        const answer = await ask(entry.name, {
          secret,
          name: entry.name,
          message: entry.name,
          placeholder: secret
            ? undefined
            : present
              ? messages.clearValue
              : fallback || messages.emptyDefault,
          hasValue: Boolean(fallback),
          defaultValue: secret || present ? undefined : fallback,
          initialValue: present && !secret ? fallback : undefined,
          resettable: true,
          type: entry.metadata.type,
          options: entry.metadata.options?.map((option) =>
            typeof option === 'string' ? { value: option, label: option } : option,
          ),
        })
        value =
          answer === RESET_TO_DEFAULT
            ? entry.value
            : answer === '' && (!present || secret)
              ? fallback
              : answer
        const validation = validateValue(entry, value)
        if (validation) {
          log(validation)
          continue
        }
        if (answer === RESET_TO_DEFAULT) log(messages.resetApplied(entry.name))
        try {
          declaration(entry.name, value)
          break
        } catch (error) {
          if (!(error instanceof EnvironmentSetupError)) throw error
          log(error.message)
        }
      }
    } else if (!Object.hasOwn(connectionFamilies, entry.name)) {
      log(messages.preparedDefault(entry.name, derivedDefaults.test(entry.name)))
    }
    const validation = validateValue(entry, value)
    if (validation) throw new EnvironmentSetupError(validation)
    declaration(entry.name, value)
    values[entry.name] = value
    if (!present || value !== initialValues[entry.name]) selected.set(entry.name, value)
  }
  const targets = new Set(
    nonInteractive
      ? entries.filter(
          ({ name, metadata }) =>
            !supplied.has(name) || (metadata.required && !initialValues[name].trim()),
        )
      : complete
        ? entries
        : missing,
  )
  const empty = entries.filter(
    (entry) => supplied.has(entry.name) && initialValues[entry.name] === '' && entry.value !== '',
  )
  if (!nonInteractive && !guided && empty.length) {
    log(messages.emptyValues(empty.map((entry) => entry.name)))
    if (await confirm(messages.repairEmpty)) for (const entry of empty) targets.add(entry)
  }

  const sections = new Map()
  for (const entry of entries) {
    if (!sections.has(entry.section)) sections.set(entry.section, [])
    sections.get(entry.section).push(entry)
  }
  for (const [section, group] of sections) {
    if (!group.some((entry) => targets.has(entry))) continue
    log(`\n${section ?? messages.section}`)
    for (const entry of group.filter(
      ({ name }) => !Object.hasOwn(connectionFamilies, name) && !derivedDefaults.test(name),
    ))
      if (targets.has(entry)) await collect(entry)

    const calculated = []
    const custom = []
    for (const entry of group) {
      const { name } = entry
      if (derivedDefaults.test(name) && targets.has(entry)) await collect(entry)
      if (!Object.hasOwn(connectionFamilies, name)) continue
      const current = initialValues[name]
      if (current === undefined || (targets.has(entry) && !current.trim())) {
        await collect(entry, false)
        calculated.push(name)
        continue
      }
      if (nonInteractive) continue
      const prefix = connectionFamilies[name]
      if (!connectionParts.some((part) => selected.has(`${prefix}_${part}`))) continue
      let before
      try {
        before = connectionDefault(name, initialValues, entry.value, defaults)
      } catch (error) {
        if (!(error instanceof EnvironmentSetupError)) throw error
        // Une ancienne configuration invalide ne doit pas bloquer sa correction.
      }
      if (current !== before) {
        custom.push(name)
        continue
      }
      await collect(entry, false)
      if (selected.has(name)) calculated.push(name)
    }
    if (calculated.length) log(messages.calculated(calculated))
    if (custom.length) log(messages.customConnections(custom))
  }
  for (const { name, metadata } of entries) {
    if (metadata.required && !values[name]?.trim())
      throw new EnvironmentSetupError(messages.missingValue(name))
  }
  const removed = new Set()
  if (!nonInteractive && unknown.length) {
    log(messages.cleanupNotice)
    const retained = await ask(messages.cleanupQuestion, {
      type: 'multiselect',
      options: unknown.map((name) => ({ value: name, label: name })),
      initialValues: unknown,
    })
    for (const name of unknown) if (!retained.includes(name)) removed.add(name)
    if (removed.size) log(messages.removals([...removed]))
  }
  let content = template
  if (choice === '4' && !removed.size) {
    content = previous.content
  } else if (previous) {
    content = updateEnvironmentFile(
      previous.content,
      entries,
      selected,
      existing,
      removed,
      nonInteractive,
    )
  } else {
    for (const entry of [...entries].reverse()) {
      if (!selected.has(entry.name)) continue
      const newline = entry.raw.endsWith('\r\n') ? '\r\n' : entry.raw.endsWith('\n') ? '\n' : ''
      content =
        content.slice(0, entry.start) +
        declaration(entry.name, selected.get(entry.name)) +
        (entry.comment ? ` ${entry.comment.trimStart()}` : '') +
        newline +
        content.slice(entry.end)
    }
  }
  const commentsOnly = previous?.content === content
  if (commentsOnly) {
    if (nonInteractive) {
      log(messages.unchanged)
      return { changed: false }
    }
    const stripped = withoutComments(content)
    if (stripped === content || !(await confirm(messages.removeComments))) {
      log(messages.unchanged)
      return { changed: false }
    }
    log(messages.stripComments)
    content = stripped
  } else {
    log(messages.summary(selected.size, removed.size))
    if (
      !nonInteractive &&
      !(await confirm(`${previous ? messages.save : messages.create} .env ?`, true))
    ) {
      log(messages.refused)
      return { changed: false }
    }
  }
  const preserveLayout = nonInteractive && previous
  const ordered = preserveLayout ? content : orderDeclarations(content, entries)
  if (ordered !== content) log(messages.ordering)
  content = ordered
  if (nonInteractive && !previous) {
    content = withoutComments(content)
  } else if (!nonInteractive && !commentsOnly) {
    const stripped = withoutComments(content)
    if (
      (!previous || stripped !== content) &&
      !(await confirm(messages.keepComments, Boolean(previous)))
    ) {
      if (stripped !== content) log(messages.stripComments)
      content = stripped
    }
  }
  if (!preserveLayout) content = formatSectionSpacing(content)
  const parsed = parseEnv(content)
  for (const [name, value] of Object.entries(values)) {
    if (!removed.has(name) && parsed[name] !== value)
      throw new EnvironmentSetupError(messages.invalidResult(name))
  }
  for (const name of removed) {
    if (Object.hasOwn(parsed, name)) throw new EnvironmentSetupError(messages.invalidRemoval(name))
  }
  await save(filename, content, previous, log)
  log(messages.saved)
  return { changed: true }
}

async function answer(question) {
  const value = await question
  if (prompts.isCancel(value)) throw new DOMException('interrupted', 'AbortError')
  return value
}

function maskedQuestion(streams, message, hasValue) {
  const style = (format, value) => styleText(format, value, { stream: streams.output })
  return new PasswordPrompt({
    ...streams,
    mask: secretMask,
    render() {
      const guide = prompts.settings.withGuide
      const bar = guide ? style('gray', prompts.S_BAR) : ''
      const heading = `${guide ? `${bar}\n` : ''}${prompts.symbol(this.state)}  ${message}`
      if (this.state === 'submit' || this.state === 'cancel') return heading
      const input =
        hasValue && !this.userInput ? style('dim', secretMask.repeat(5)) : this.userInputWithCursor
      const activeBar = guide ? style('cyan', prompts.S_BAR) : ''
      const end = guide ? style('cyan', prompts.S_BAR_END) : ''
      return `${heading}\n${activeBar}  ${input}\n${end}\n`
    },
  }).prompt()
}

export function interactiveQuestions(input = process.stdin, output = process.stdout) {
  const streams = { input, output }
  prompts.intro(styleText('underline', title, { stream: output }), streams)
  prompts.log.message(['---', description, '', usage, cancellationHelp, '---'].join('\n'), streams)
  prompts.log.info(resetHelp, streams)
  return {
    async ask(prompt, options = {}) {
      const { message = prompt, secret, placeholder, defaultValue } = options
      if (options.type === 'confirm') {
        return answer(
          prompts.confirm({
            ...streams,
            message,
            initialValue: options.initialValue ?? false,
            active: messages.yes,
            inactive: messages.no,
          }),
        )
      }
      if (options.type === 'multiselect') {
        return answer(
          prompts.multiselect({
            ...streams,
            message,
            options: options.options,
            initialValues: options.initialValues,
            required: false,
            showInstructions: false,
          }),
        )
      }
      async function field(render) {
        if (!options.resettable) return answer(render(streams))
        const controller = new AbortController()
        let reset = false
        const question = render({ ...streams, signal: controller.signal })
        const onKeypress = (_text, key) => {
          if (key?.ctrl && key.name === 'r') {
            reset = true
            controller.abort()
          }
        }
        input.on('keypress', onKeypress)
        try {
          const value = await question
          return reset ? RESET_TO_DEFAULT : await answer(value)
        } finally {
          input.off('keypress', onKeypress)
        }
      }
      const fieldMessage = options.resettable ? messages.resetField(message) : message
      const items =
        options.type === 'boolean'
          ? [
              { value: 'true', label: messages.yes },
              { value: 'false', label: messages.no },
            ]
          : options.options
      if (items && !secret) {
        const choices =
          options.initialValue !== undefined &&
          !items.some((item) => item.value === options.initialValue)
            ? [
                ...items,
                {
                  value: options.initialValue,
                  label: options.initialValue,
                  hint: messages.invalidCurrent,
                },
              ]
            : items
        return field((common) =>
          prompts.select({
            ...common,
            message: fieldMessage,
            options: choices,
            initialValue:
              options.initialValue ??
              (items.some((item) => item.value === defaultValue) ? defaultValue : undefined),
            showInstructions: false,
          }),
        )
      }
      if (secret) {
        return field((common) =>
          maskedQuestion(
            common,
            options.resettable ? messages.secretField(message) : message,
            options.hasValue,
          ),
        )
      }
      const initialValue = options.initialValue
      return field((common) => {
        const multiline = initialValue?.includes('\n')
        const text = multiline ? prompts.multiline : prompts.text
        return text({
          ...common,
          message: multiline ? messages.multilineField(fieldMessage) : fieldMessage,
          placeholder,
          defaultValue,
          initialValue,
        })
      })
    },
    log(message) {
      prompts.log.info(message.trim(), streams)
    },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const nonInteractive = args.length === 1 && ['--non-interactive', '-ni'].includes(args[0])
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(messages.help)
  } else if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
    console.log(version)
  } else if (!nonInteractive && (args.length || !process.stdin.isTTY || !process.stdout.isTTY)) {
    console.error(args.length ? messages.unknownOption : messages.terminalRequired)
    process.exitCode = 1
  } else if (!nonInteractive && process.env.TERM === 'dumb') {
    console.error(messages.ansiRequired)
    process.exitCode = 1
  } else {
    try {
      await setupEnvironment(nonInteractive ? { nonInteractive } : interactiveQuestions())
    } catch (error) {
      const message = error instanceof EnvironmentSetupError ? error.message : messages.fileError
      console.error(error.name === 'AbortError' ? messages.interrupted : messages.failure(message))
      process.exitCode = error.name === 'AbortError' ? 130 : 1
    }
  }
}
