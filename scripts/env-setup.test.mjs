import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs, {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv, stripVTControlCharacters } from 'node:util'

import { parse as parseDotenv } from 'dotenv'
import pg from 'pg'

import { RESET_TO_DEFAULT, interactiveQuestions, setupEnvironment } from './env-setup.mjs'

const template = `# Modèle fictif
# === PostgreSQL ===
PG_HOST=localhost
PG_PORT=5432
PG_DB=ban
PG_USER=user
PG_PASSWORD=pass
PG_URI=postgres://user:pass@localhost:5432/ban
PG_URL=postgres://user:pass@localhost:5432/ban?schema=ban
# === Facultatif ===
# OPTIONAL=
# DOWNLOAD_MODE=ask
`

async function fixture(t, example = template, existing) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ban-env-setup-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, '.env.example'), example)
  if (existing !== undefined) await writeFile(path.join(root, '.env'), existing)
  return root
}

function questions(answers = {}) {
  const prompts = []
  const logs = []
  return {
    prompts,
    logs,
    ask: async (prompt, options) => {
      prompts.push({ prompt, ...options })
      let value = prompt === 'Parcours' ? '1' : (options?.initialValue ?? '')
      if (/^(Créer|Enregistrer)/.test(prompt)) value = false
      for (const [prefix, answer] of Object.entries(answers)) {
        if (!prompt.startsWith(prefix)) continue
        value = typeof answer === 'function' ? await answer() : answer
        break
      }
      if (options?.type === 'confirm')
        return typeof value === 'boolean' ? value : /^(o|oui|y|yes)$/i.test(String(value))
      if (options?.type === 'multiselect' && value === '') return options.initialValues
      return value
    },
    log: (message) => logs.push(message),
  }
}

test('default creation keeps section titles, requires confirmation and is idempotent', async (t) => {
  const root = await fixture(t)
  const ui = questions({ Parcours: '2', Créer: 'oui' })
  assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
  assert.deepEqual(
    ui.prompts[0].options.map(({ label }) => label),
    ['Configurer les variables', 'Utiliser les valeurs par défaut'],
  )
  const actual = await readFile(path.join(root, '.env'), 'utf8')
  assert.deepEqual(parseEnv(actual), parseEnv(template))
  assert.match(actual, /^# === PostgreSQL ===$/m)
  assert.doesNotMatch(actual, /^# === Facultatif ===$/m)
  assert.doesNotMatch(actual, /# OPTIONAL=/)
  assert.doesNotMatch(actual, /# DOWNLOAD_MODE=ask/)
  if (process.platform !== 'win32')
    assert.equal((await stat(path.join(root, '.env'))).mode & 0o777, 0o600)
  assert.deepEqual(await setupEnvironment({ root, ...questions({ Parcours: '4' }) }), {
    changed: false,
  })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), actual)
})

test('new declarations omit unnecessary quotes and preserve special values for Node and dotenv', async (t) => {
  const examples = [
    ['localhost', 'VALUE=localhost'],
    ['5432', 'VALUE=5432'],
    ['http://localhost:9000', 'VALUE=http://localhost:9000'],
    ['', 'VALUE='],
    [' leading and trailing spaces ', "VALUE=' leading and trailing spaces '"],
    ['synthetic#value', "VALUE='synthetic#value'"],
    ['$HOME', "VALUE='$HOME'"],
    ['synthetic\\path', "VALUE='synthetic\\path'"],
    ['first\nsecond', "VALUE='first\nsecond'"],
    ['"literal quotes"', 'VALUE=\'"literal quotes"\''],
  ]
  for (const [value, expected] of examples) {
    const root = await fixture(t, 'VALUE=\n')
    await setupEnvironment({ root, ...questions({ VALUE: value, Créer: 'o' }) })
    const content = await readFile(path.join(root, '.env'), 'utf8')
    assert.equal(content, `${expected}\n`)
    assert.deepEqual(Object.entries(parseEnv(content)), [['VALUE', value]])
    assert.deepEqual(Object.entries(parseDotenv(content)), [['VALUE', value]])
  }
})

test('guided creation encodes credentials and keeps the BAN schema independent of the database name', async (t) => {
  const root = await fixture(t)
  const password = 'fictive:@# password'
  const ui = questions({
    PG_HOST: '::1',
    PG_PORT: '54321',
    PG_DB: 'local-dev',
    PG_USER: 'fictive@user',
    PG_PASSWORD: password,
    Créer: 'o',
  })
  await setupEnvironment({ root, ...ui })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.PG_PASSWORD, password)
  const uri = new URL(values.PG_URL)
  assert.equal(uri.hostname, '[::1]')
  assert.equal(uri.port, '54321')
  assert.equal(decodeURIComponent(uri.username), 'fictive@user')
  assert.equal(decodeURIComponent(uri.password), password)
  assert.equal(uri.pathname, '/local-dev')
  assert.equal(uri.searchParams.get('schema'), 'ban')
  assert.ok(ui.prompts.find((item) => item.prompt.startsWith('PG_PASSWORD')).secret)
  assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes(password))
})

test('connection hosts reject URI separators and preserve DNS and IPv6 destinations', async (t) => {
  for (const host of [
    'localhost/other',
    'localhost?host=other',
    'localhost#other',
    'user@host',
    'host\\other',
    'host%2fother',
  ]) {
    const root = await fixture(t)
    await assert.rejects(
      setupEnvironment({ root, ...questions({ PG_HOST: host, Créer: 'o' }) }),
      /Impossible de calculer PG_URI/,
    )
    assert.ok(!(await readdir(root)).includes('.env'))
  }
  for (const host of ['db.example.test', '::1', '[2001:db8::1]']) {
    const root = await fixture(t)
    await setupEnvironment({ root, ...questions({ PG_HOST: host, Créer: 'o' }) })
    const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
    const consumer = new pg.Client({ connectionString: values.PG_URI }).connectionParameters
    assert.equal(consumer.host.replace(/^\[|\]$/g, ''), host.replace(/^\[|\]$/g, ''))
    assert.equal(consumer.port, 5432)
    assert.equal(consumer.database, 'ban')
  }
})

test('generated PostgreSQL database names round-trip through the actual consumer', async (t) => {
  for (const database of ['ban@dev', 'ban / équipe', 'ban%dev', 'ban:dev;test', 'ban%40dev']) {
    const root = await fixture(t)
    await setupEnvironment({ root, ...questions({ PG_DB: database, Créer: 'o' }) })
    const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
    for (const name of ['PG_URI', 'PG_URL']) {
      const consumer = new pg.Client({ connectionString: values[name] }).connectionParameters
      assert.equal(consumer.database, database)
    }
    assert.equal(new URL(values.PG_URL).searchParams.get('schema'), 'ban')
  }
  for (const database of ['ban?dev', 'ban#dev', '.']) {
    const root = await fixture(t)
    await assert.rejects(
      setupEnvironment({ root, ...questions({ PG_DB: database, Créer: 'o' }) }),
      /PG_DB/,
    )
    assert.ok(!(await readdir(root)).includes('.env'))
  }
})

test('guided updates calculate empty connection URIs and keep nonempty custom URIs', async (t) => {
  const example = `${template}MONGO_HOST=localhost\nMONGO_PORT=27017\nMONGO_DB=ban\nMONGO_URI=mongodb://localhost:27017/ban\nRABBITMQ_HOST=localhost\nRABBITMQ_PORT=5672\nRABBIT_URL=amqp://localhost:5672\n`
  for (const mode of ['1', '3']) {
    const existing = `${example.replace(/^(PG_URI|PG_URL|MONGO_URI|RABBIT_URL)=.+$/gm, '$1=')}CUSTOM=kept\n`
    const root = await fixture(
      t,
      example,
      mode === '3' ? existing.replace(/^PG_URL=.*\n/m, '') : existing,
    )
    await setupEnvironment({ root, ...questions({ Parcours: mode, Enregistrer: 'o' }) })
    const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
    for (const name of mode === '3'
      ? ['PG_URL']
      : ['PG_URI', 'PG_URL', 'MONGO_URI', 'RABBIT_URL']) {
      assert.equal(values[name], parseEnv(example)[name])
    }
  }
})

test('updates strip comments and preserve unknown variables, multiline values and existing nonempty values', async (t) => {
  const existing =
    "# Configuration privée fictive\nPG_HOST=other-host\n# OPTIONAL=\nPG_PASSWORD='synthetic:# value'\nPG_URL=postgres://custom.invalid/base?schema=private\nEXTRA='first\n# commentaire dans la valeur\n# === Faux titre ===\nPG_PORT=not-an-assignment\nlast'\n"
  const root = await fixture(t, template, existing)
  await setupEnvironment({
    root,
    ...questions({ Parcours: '2', Enregistrer: 'oui', 'Voulez-vous conserver': 'non' }),
  })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.doesNotMatch(after, /# Configuration privée fictive/)
  assert.ok(after.includes("PG_PASSWORD='synthetic:# value'"))
  assert.ok(
    after.includes(
      "EXTRA='first\n# commentaire dans la valeur\n# === Faux titre ===\nPG_PORT=not-an-assignment\nlast'",
    ),
  )
  const values = parseEnv(after)
  for (const [name, value] of Object.entries(parseEnv(existing))) assert.equal(values[name], value)
  assert.equal(values.PG_PORT, '5432')
  assert.equal(new URL(values.PG_URI).hostname, 'other-host')
  assert.doesNotMatch(after, /# OPTIONAL=/)
  assert.equal((after.match(/^PG_HOST=/gm) ?? []).length, 1)
})

test('blank existing values remain intact unless their repair is explicitly accepted', async (t) => {
  const existing = 'PG_USER= # intention explicite\nPG_PASSWORD=\n'
  const root = await fixture(t, template, existing)
  await setupEnvironment({
    root,
    ...questions({ Parcours: '2', Enregistrer: 'o', 'Voulez-vous conserver': 'non' }),
  })
  const unchangedValues = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(unchangedValues.PG_USER, '')
  assert.equal(unchangedValues.PG_PASSWORD, '')
  const second = await fixture(t, template, existing)
  await setupEnvironment({
    root: second,
    ...questions({
      Parcours: '2',
      Compléter: 'oui',
      Enregistrer: 'o',
      'Voulez-vous conserver': 'non',
    }),
  })
  const after = await readFile(path.join(second, '.env'), 'utf8')
  const values = parseEnv(after)
  assert.equal(values.PG_USER, 'user')
  assert.equal(values.PG_PASSWORD, 'pass')
  assert.equal(new URL(values.PG_URL).username, 'user')
  assert.doesNotMatch(after, /# intention explicite/)
})

test('guided mode offers every existing field and keeps an unchanged file byte for byte', async (t) => {
  const example = `HOST=localhost
# @env {"type":"integer"}
COUNT=2
# @env {"type":"boolean"}
FLAG=true
# @env {"type":"select","options":["s3","local","both"]}
CHOICE=s3
# @env {"type":"password"}
PRIVATE=synthetic-default
PG_URI=postgres://localhost/example
`
  const existing =
    "# Commentaire\r\nHOST='development' # local\r\nCOUNT=3\r\nFLAG=false\r\nCHOICE=local\r\nPRIVATE=synthetic-current\r\nPG_URI=postgres://custom.invalid/database\r\n"
  const root = await fixture(t, example, existing)
  const ui = questions()
  assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: false })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
  assert.equal(ui.prompts[0].initialValue, '4')
  assert.equal(ui.prompts[1].prompt, 'HOST')
  for (const [name, value] of [
    ['HOST', 'development'],
    ['COUNT', '3'],
    ['FLAG', 'false'],
    ['CHOICE', 'local'],
  ]) {
    assert.equal(ui.prompts.find(({ prompt }) => prompt === name).initialValue, value)
  }
  assert.ok(!ui.prompts.some(({ prompt }) => prompt === 'PG_URI'))
  const secretPrompt = ui.prompts.find(({ prompt }) => prompt === 'PRIVATE')
  assert.ok(secretPrompt.secret)
  assert.equal(secretPrompt.initialValue, undefined)
  assert.equal(secretPrompt.defaultValue, undefined)
  assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('synthetic-current'))
  assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('postgres://custom.invalid'))
})

test('guided edits update duplicate and multiline declarations while retaining prefixes', async (t) => {
  const example = 'FIRST=default\nSECOND=default\nMULTI=default\n'
  const existing =
    "  export FIRST='old' # première\r\nFIRST=last # seconde\r\nSECOND=\"keep\" # inchangé\r\nMULTI='first\r\nFIRST=inside-value\r\nlast' # multilignes\r\n"
  const root = await fixture(t, example, existing)
  await setupEnvironment({
    root,
    ...questions({
      FIRST: 'new',
      MULTI: 'single-line',
      Enregistrer: 'o',
      'Voulez-vous conserver': 'non',
    }),
  })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.equal(after, '  export FIRST=new\r\nFIRST=new\r\nSECOND="keep"\r\nMULTI=single-line\r\n')
  assert.deepEqual({ ...parseEnv(after) }, { FIRST: 'new', SECOND: 'keep', MULTI: 'single-line' })
})

test('each field can be reset independently, including secrets and empty template defaults', async (t) => {
  const example =
    'TEXT=default\nNUMBER=2\nFLAG=true\nCHOICE=s3\nPASSWORD=synthetic-default\nEMPTY=\n'
  const existing =
    'TEXT=custom\nNUMBER=3\nFLAG=false\nCHOICE=local\nPASSWORD=synthetic-current\nEMPTY=custom\n'
  for (const name of Object.keys(parseEnv(example))) {
    const root = await fixture(t, example, existing)
    const ui = questions({ [name]: RESET_TO_DEFAULT, Enregistrer: 'o' })
    assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
    const expected = { ...parseEnv(existing), [name]: parseEnv(example)[name] }
    assert.deepEqual(
      Object.entries(parseEnv(await readFile(path.join(root, '.env'), 'utf8'))),
      Object.entries(expected),
    )
  }
})

test('guided edits can be refused or interrupted without changing the existing file', async (t) => {
  const existing = 'FIRST=custom\nSECOND=kept\n'
  const root = await fixture(t, 'FIRST=default\nSECOND=default\n', existing)
  assert.deepEqual(await setupEnvironment({ root, ...questions({ FIRST: 'edited' }) }), {
    changed: false,
  })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
  const ui = questions({
    FIRST: 'edited',
    SECOND: () => {
      throw new DOMException('interrupted', 'AbortError')
    },
  })
  await assert.rejects(setupEnvironment({ root, ...ui }), { name: 'AbortError' })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
})

test('commented variables stay in the template without being offered or activated', async (t) => {
  const root = await fixture(t, `${template}# UNFINISHED='\n`)
  const ui = questions({ DOWNLOAD_MODE: 'never', Créer: 'oui' })
  await setupEnvironment({ root, ...ui })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  const values = parseEnv(after)
  assert.ok(!Object.hasOwn(values, 'DOWNLOAD_MODE'))
  assert.ok(!Object.hasOwn(values, 'OPTIONAL'))
  assert.doesNotMatch(after, /^# OPTIONAL=$/m)
  assert.doesNotMatch(after, /^# DOWNLOAD_MODE=ask$/m)
  assert.ok(!ui.prompts.some(({ prompt }) => /DOWNLOAD_MODE|OPTIONAL|Configurer/.test(prompt)))
})

test('uncommenting a template variable automatically offers it and preserves existing values', async (t) => {
  const initialTemplate = '# === Essai fictif ===\nCURRENT=default\n# FUTURE_FEATURE=proposed\n'
  const existing = 'CURRENT=custom\n# FUTURE_FEATURE=older-comment\n'
  const root = await fixture(t, initialTemplate, existing)
  const initial = questions()
  assert.deepEqual(await setupEnvironment({ root, ...initial }), { changed: false })
  assert.ok(!initial.prompts.some(({ prompt }) => prompt === 'FUTURE_FEATURE'))
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)

  await writeFile(
    path.join(root, '.env.example'),
    initialTemplate.replace('# FUTURE_FEATURE=', 'FUTURE_FEATURE='),
  )
  const updated = questions({
    FUTURE_FEATURE: 'configured',
    Enregistrer: 'oui',
    'Voulez-vous conserver': 'non',
  })
  assert.deepEqual(await setupEnvironment({ root, ...updated }), { changed: true })
  assert.equal(updated.prompts.filter(({ prompt }) => prompt === 'FUTURE_FEATURE').length, 1)
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.doesNotMatch(after, /# FUTURE_FEATURE=older-comment/)
  assert.ok(after.includes('# === Essai fictif ===\nCURRENT=custom\nFUTURE_FEATURE=configured\n'))
  assert.equal(parseEnv(after).CURRENT, 'custom')
  assert.equal(parseEnv(after).FUTURE_FEATURE, 'configured')
  assert.deepEqual(await setupEnvironment({ root, ...questions() }), { changed: false })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), after)
})

test('annotations define arbitrary numeric, boolean, password and enumerated variables', async (t) => {
  const example = `# @env {"type":"integer","min":1,"max":5}
WORKERS=2
# @env {"type":"number","min":0.1,"max":2}
RATE=1.5
# @env {"type":"boolean"}
FLAG=true
# @env {"type":"select","options":["local",{"value":"remote","label":"Distant","hint":"essai fictif"}]}
LOCATION=local
# @env {"type":"password"}
CREDENTIAL=synthetic-default
`
  const root = await fixture(t, example)
  const workers = ['invalid', '0', '2.5', '8', '3']
  const rates = ['NaN', '0.25']
  const flags = ['maybe', 'false']
  const locations = ['elsewhere', 'remote']
  const ui = questions({
    WORKERS: () => workers.shift(),
    RATE: () => rates.shift(),
    FLAG: () => flags.shift(),
    LOCATION: () => locations.shift(),
    CREDENTIAL: 'synthetic-private-input',
    Créer: 'o',
  })
  await setupEnvironment({ root, ...ui })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.WORKERS, '3')
  assert.equal(values.RATE, '0.25')
  assert.equal(values.FLAG, 'false')
  assert.equal(values.LOCATION, 'remote')
  assert.equal(values.CREDENTIAL, 'synthetic-private-input')
  assert.equal(ui.prompts.filter(({ prompt }) => prompt === 'WORKERS').length, 5)
  assert.equal(ui.prompts.find(({ prompt }) => prompt === 'LOCATION').options[1].label, 'Distant')
  assert.ok(ui.prompts.find(({ prompt }) => prompt === 'CREDENTIAL').secret)
  assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('synthetic-private-input'))
  assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('synthetic-default'))
})

test('invalid annotations and incompatible defaults stop before writing configuration', async (t) => {
  for (const annotation of [
    '{invalid',
    '{"type":"unsupported"}',
    '{"type":"select"}',
    '{"type":"select","options":["a","a"]}',
    '{"type":"select","options":[""]}',
    '{"type":"select","options":[1]}',
    '{"type":"integer","min":5,"max":1}',
    '{"type":"text","min":1}',
    '{"type":"boolean","options":["true"]}',
    '{"type":"text","unrecognized":true}',
    '{"required":"true"}',
    '{"type":"text","required":1}',
  ]) {
    const root = await fixture(t, `# @env ${annotation}\nVALUE=default\n`)
    await assert.rejects(
      setupEnvironment({ root, ...questions() }),
      /Annotation @env invalide pour VALUE/,
    )
    assert.deepEqual(await readdir(root), ['.env.example'])
  }
  const root = await fixture(t, '# @env {"type":"integer"}\nVALUE=not-a-number\n')
  await assert.rejects(
    setupEnvironment({ root, ...questions({ Parcours: '2', Créer: 'o' }) }),
    /entier attendu/,
  )
  assert.deepEqual(await readdir(root), ['.env.example'])
})

test('cleanup removes unchecked unknown declarations, including duplicates and multiline values', async (t) => {
  for (const newline of ['\n', '\r\n']) {
    const example = `CURRENT=default${newline}# STANDBY=future${newline}`
    const existing = [
      '# Commentaire conservé',
      "CURRENT='custom'",
      'KEEP=synthetic-kept-secret',
      'REMOVE=first',
      "REMOVE='first",
      'CURRENT=inside-multiline',
      "last'",
      'STANDBY=synthetic-reserved-secret',
      '',
    ].join(newline)
    const root = await fixture(t, example, existing)
    const ui = questions({
      'Variables supplémentaires': ['KEEP'],
      Enregistrer: 'o',
      'Voulez-vous conserver': 'non',
    })
    assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
    const after = await readFile(path.join(root, '.env'), 'utf8')
    assert.equal(
      after,
      [
        "CURRENT='custom'",
        '',
        '# === Variable(s) supplémentaire(s) ===',
        'KEEP=synthetic-kept-secret',
        '',
      ].join(newline),
    )
    assert.deepEqual(Object.entries(parseEnv(after)), [
      ['CURRENT', 'custom'],
      ['KEEP', 'synthetic-kept-secret'],
    ])
    const selection = ui.prompts.find(({ type }) => type === 'multiselect')
    assert.deepEqual(selection.initialValues, ['KEEP', 'REMOVE', 'STANDBY'])
    assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('synthetic-kept-secret'))
    assert.ok(!JSON.stringify([ui.prompts, ui.logs]).includes('synthetic-reserved-secret'))
    assert.deepEqual(await setupEnvironment({ root, ...questions() }), { changed: false })
    assert.equal(await readFile(path.join(root, '.env'), 'utf8'), after)
  }
})

test('cleanup keeps all variables by default and requires confirmation even when every extra is unchecked', async (t) => {
  const existing = 'CURRENT=custom\n# === Variable(s) supplémentaire(s) ===\nOLD=synthetic-secret\n'
  for (const answers of [
    {},
    { 'Variables supplémentaires': [] },
    { 'Variables supplémentaires': [], Enregistrer: 'o' },
  ]) {
    const root = await fixture(t, 'CURRENT=default\n', existing)
    const accepted = answers.Enregistrer === 'o'
    assert.deepEqual(await setupEnvironment({ root, ...questions(answers) }), { changed: accepted })
    assert.equal(
      await readFile(path.join(root, '.env'), 'utf8'),
      accepted ? 'CURRENT=custom\n' : existing,
    )
  }
  const root = await fixture(t, 'CURRENT=default\n', existing)
  const ui = questions({
    'Variables supplémentaires': () => {
      throw new DOMException('interrupted', 'AbortError')
    },
  })
  await assert.rejects(setupEnvironment({ root, ...ui }), { name: 'AbortError' })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
})

test('new URI defaults use the selected MongoDB, RabbitMQ, S3 and pgAdmin parameters', async (t) => {
  const example = `# === Connexions fictives ===
MONGO_HOST=localhost
MONGO_PORT=27017
MONGO_DB=ban
MONGO_URI=mongodb://localhost:27017/ban
RABBITMQ_HOST=localhost
RABBITMQ_PORT=5672
RABBITMQ_USER=guest
RABBITMQ_PASSWORD=guest
RABBIT_URL=amqp://guest:guest@localhost:5672
PGADMIN_DEFAULT_EMAIL=admin@example.test
PGADMIN_DEFAULT_PASSWORD=change-me
PGADMIN_EMAIL=admin@example.test
PGADMIN_PASSWORD=change-me
RUSTFS_API_PORT=9000
RUSTFS_ACCESS_KEY=fictive-key
RUSTFS_SECRET_KEY=fictive-secret
EXPORT_S3_ENDPOINT=http://localhost:9000
EXPORT_S3_ACCESS_KEY_ID=fictive-key
EXPORT_S3_SECRET_ACCESS_KEY=fictive-secret
`
  const root = await fixture(t, example)
  await setupEnvironment({
    root,
    ...questions({
      MONGO_PORT: '27018',
      RABBITMQ_USER: 'fictive@worker',
      PGADMIN_DEFAULT_EMAIL: 'dev@example.test',
      RUSTFS_API_PORT: '19000',
      RUSTFS_SECRET_KEY: 'synthetic secret',
      Créer: 'o',
    }),
  })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.MONGO_URI, 'mongodb://localhost:27018/ban')
  assert.equal(decodeURIComponent(new URL(values.RABBIT_URL).username), 'fictive@worker')
  assert.equal(values.PGADMIN_EMAIL, 'dev@example.test')
  assert.equal(values.EXPORT_S3_ENDPOINT, 'http://localhost:19000')
  assert.equal(values.EXPORT_S3_SECRET_ACCESS_KEY, 'synthetic secret')
})

test('guided updates refresh S3 defaults following RustFS and retain customized values', async (t) => {
  const example = `# === RustFS ===
RUSTFS_API_PORT=9000
RUSTFS_ACCESS_KEY=template-key
RUSTFS_SECRET_KEY=template-secret
# === S3 ===
EXPORT_S3_ENDPOINT=http://localhost:9000
EXPORT_S3_ACCESS_KEY_ID=template-key
EXPORT_S3_SECRET_ACCESS_KEY=template-secret
`
  for (const customized of [false, true]) {
    const existing = `# === RustFS ===
RUSTFS_API_PORT=19000
RUSTFS_ACCESS_KEY=previous-key
RUSTFS_SECRET_KEY=previous-secret
# === S3 ===
EXPORT_S3_ENDPOINT=${customized ? 'https://storage.example.test' : 'http://localhost:19000'}
EXPORT_S3_ACCESS_KEY_ID=${customized ? 'independent-key' : 'previous-key'}
EXPORT_S3_SECRET_ACCESS_KEY=${customized ? 'independent-secret' : 'previous-secret'}
`
    const root = await fixture(t, example, existing)
    const ui = questions({
      RUSTFS_API_PORT: '29000',
      RUSTFS_ACCESS_KEY: 'updated-key',
      RUSTFS_SECRET_KEY: 'updated-secret',
      Enregistrer: 'o',
    })
    await setupEnvironment({ root, ...ui })
    const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
    assert.equal(
      values.EXPORT_S3_ENDPOINT,
      customized ? 'https://storage.example.test' : 'http://localhost:29000',
    )
    assert.equal(values.EXPORT_S3_ACCESS_KEY_ID, customized ? 'independent-key' : 'updated-key')
    assert.equal(
      values.EXPORT_S3_SECRET_ACCESS_KEY,
      customized ? 'independent-secret' : 'updated-secret',
    )
    assert.ok(!ui.logs.join('\n').includes('secret'))
  }
})

test('literal shell expressions and dotenv-special characters are stored without execution', async (t) => {
  const root = await fixture(t)
  const value = '$(touch SHOULD_NOT_EXIST) `literal` "quoted" # synthetic'
  await setupEnvironment({ root, ...questions({ PG_PASSWORD: value, Créer: 'o' }) })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.PG_PASSWORD, value)
  assert.ok(!(await readdir(root)).includes('SHOULD_NOT_EXIST'))
  const child = spawnSync(
    process.execPath,
    [
      `--env-file=${path.join(root, '.env')}`,
      '-e',
      'process.stdout.write(process.env.PG_PASSWORD)',
    ],
    { encoding: 'utf8', env: { PATH: process.env.PATH } },
  )
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, value)
})

test('duplicate declarations and CRLF in an existing file are preserved', async (t) => {
  const existing = 'PG_HOST=first\r\nPG_HOST=second\r\n# PRIVATE=\r\n'
  const root = await fixture(t, template, existing)
  await setupEnvironment({
    root,
    ...questions({ Parcours: '2', Enregistrer: 'o', 'Voulez-vous conserver': 'non' }),
  })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.ok(after.includes('PG_HOST=first\r\nPG_HOST=second\r\n'))
  assert.doesNotMatch(after, /# PRIVATE=/)
  assert.equal(parseEnv(after).PG_HOST, 'second')
  assert.ok(!/(?<!\r)\n/.test(after))
})

test('refusal, invalid mode or interruption never writes the target', async (t) => {
  for (const answers of [{ Parcours: '2' }, { Parcours: 'invalid' }]) {
    const root = await fixture(t)
    const task = setupEnvironment({ root, ...questions(answers) })
    if (answers.Parcours === 'invalid') await assert.rejects(task, /parcours/)
    else assert.deepEqual(await task, { changed: false })
    assert.ok(!(await readdir(root)).includes('.env'))
  }
  const root = await fixture(t)
  await assert.rejects(
    setupEnvironment({
      root,
      ask: async () => {
        throw new DOMException('interrupted', 'AbortError')
      },
      log() {},
    }),
    { name: 'AbortError' },
  )
  assert.ok(!(await readdir(root)).includes('.env'))
})

test('concurrent creation or editing is detected, preserves the other file and removes temporaries', async (t) => {
  for (const existing of [undefined, 'PG_HOST=original\n']) {
    const root = await fixture(t, template, existing)
    const ui = questions({
      Parcours: '2',
      [existing ? 'Enregistrer' : 'Créer']: async () => {
        await writeFile(path.join(root, '.env'), 'EXTERNAL=synthetic\n')
        return 'o'
      },
    })
    await assert.rejects(setupEnvironment({ root, ...ui }), /changé/)
    assert.equal(await readFile(path.join(root, '.env'), 'utf8'), 'EXTERNAL=synthetic\n')
    assert.deepEqual((await readdir(root)).sort(), ['.env', '.env.example'])
  }
})

test('simultaneous assistant saves cannot both overwrite the same snapshot', async (t) => {
  const root = await fixture(t, 'VALUE=default\n', 'VALUE=old\n')
  const reachedRename = Promise.withResolvers()
  const releaseRename = Promise.withResolvers()
  const rename = fs.rename
  let first = true
  t.mock.method(fs, 'rename', async (...args) => {
    if (first) {
      first = false
      reachedRename.resolve()
      await releaseRename.promise
    }
    return rename(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const firstSave = setupEnvironment({
    root,
    ...questions({ VALUE: 'first', Enregistrer: 'o' }),
  })
  await reachedRename.promise
  const secondError = await setupEnvironment({
    root,
    ...questions({ VALUE: 'second', Enregistrer: 'o' }),
  }).then(
    () => null,
    (error) => error,
  )
  releaseRename.resolve()
  await firstSave
  assert.match(secondError?.message ?? '', /sauvegarde|verrou|changé/)
  assert.equal(parseEnv(await readFile(path.join(root, '.env'), 'utf8')).VALUE, 'first')
  assert.deepEqual((await readdir(root)).sort(), ['.env', '.env.example'])
})

test('an existing save lock is refused without removing another writer lock', async (t) => {
  const root = await fixture(t, 'VALUE=default\n', 'VALUE=old\n')
  const lock = path.join(root, '.env.setup.lock')
  await writeFile(lock, 'existing-lock')
  await assert.rejects(
    setupEnvironment({ root, ...questions({ VALUE: 'new', Enregistrer: 'o' }) }),
    /verrou/,
  )
  assert.equal(await readFile(lock, 'utf8'), 'existing-lock')
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), 'VALUE=old\n')
  assert.deepEqual((await readdir(root)).sort(), ['.env', '.env.example', '.env.setup.lock'])
})

test('cleanup failures report residual files without denying a save or masking the primary error', async (t) => {
  for (const installationFails of [false, true]) {
    const root = await fixture(t, 'VALUE=default\n')
    const primary = Object.assign(new Error('synthetic-installation-failure'), { code: 'EIO' })
    const unlink = fs.unlink
    t.mock.method(fs, 'unlink', async (filename) => {
      if (String(filename).endsWith('.tmp'))
        throw Object.assign(new Error('synthetic-cleanup-failure'), { code: 'EACCES' })
      return unlink(filename)
    })
    if (installationFails)
      t.mock.method(fs, 'link', async () => {
        throw primary
      })
    syncBuiltinESMExports()
    try {
      const ui = questions({ Parcours: '2', Créer: 'o' })
      const run = setupEnvironment({ root, ...ui })
      if (installationFails) await assert.rejects(run, (error) => error === primary)
      else {
        assert.deepEqual(await run, { changed: true })
        assert.equal(await readFile(path.join(root, '.env'), 'utf8'), 'VALUE=default\n')
        assert.ok(ui.logs.some((message) => message.startsWith('Fichier .env enregistré.')))
      }
      assert.ok(ui.logs.some((message) => /Nettoyage impossible/.test(message)))
      assert.equal((await readdir(root)).filter((name) => name.endsWith('.tmp')).length, 1)
    } finally {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
  }
})

test('symbolic links and directories cannot be overwritten', async (t) => {
  const root = await fixture(t)
  await mkdir(path.join(root, '.env'))
  await assert.rejects(setupEnvironment({ root, ...questions() }), /régulier/)
  await rm(path.join(root, '.env'), { recursive: true })
  await writeFile(path.join(root, 'outside'), 'UNCHANGED=synthetic\n')
  await symlink(path.join(root, 'outside'), path.join(root, '.env'))
  await assert.rejects(setupEnvironment({ root, ...questions() }), /régulier/)
  assert.equal(await readFile(path.join(root, 'outside'), 'utf8'), 'UNCHANGED=synthetic\n')
})

test('the CLI exposes help and version without a terminal and rejects unsupported invocations', () => {
  const filename = fileURLToPath(new URL('./env-setup.mjs', import.meta.url))
  for (const args of [
    ['--help'],
    ['-h'],
    ['--version'],
    ['-v'],
    [],
    ['--ui'],
    ['--unknown'],
    ['--ui', '--unknown'],
  ]) {
    const result = spawnSync(process.execPath, [filename, ...args], { encoding: 'utf8', input: '' })
    if (['--version', '-v'].includes(args[0])) {
      assert.equal(result.status, 0)
      assert.equal(result.stdout.trim(), '1.0.0')
    } else if (['--help', '-h'].includes(args[0])) {
      assert.equal(result.status, 0)
      assert.match(result.stdout, /--version, -v/)
    } else {
      assert.equal(result.status, 1)
      assert.match(result.stderr, /env:setup|Option inconnue/)
    }
  }
})

test('noninteractive setup keeps optional empty values and repairs only required empty values', async (t) => {
  const optional = await fixture(t, 'OPTIONAL=\n')
  await setupEnvironment({ root: optional, nonInteractive: true, log() {} })
  assert.equal(await readFile(path.join(optional, '.env'), 'utf8'), 'OPTIONAL=\n')
  const example = `# @env {"required":true}
HOST=localhost
# @env {"required":false}
OPTIONAL=
# @env {"type":"integer","required":false}
COUNT=
# @env {"type":"boolean"}
FLAG=
# @env {"type":"select","options":["local","s3"]}
STORAGE=
RESETTABLE=default
PG_URI=postgres://localhost/example
ZERO=0
FALSE=false
# COMMENTED=
`
  for (const existing of [
    undefined,
    '# Kept\r\nHOST=" "\r\nOPTIONAL=\r\nRESETTABLE= # intentional\r\nPG_URI=\r\nEXTRA=\r\n',
  ]) {
    const root = await fixture(t, example, existing)
    assert.deepEqual(await setupEnvironment({ root, nonInteractive: true, log() {} }), {
      changed: true,
    })
    const filename = path.join(root, '.env')
    const after = await readFile(filename, 'utf8')
    const values = parseEnv(after)
    assert.equal(values.HOST, 'localhost')
    for (const name of ['OPTIONAL', 'COUNT', 'FLAG', 'STORAGE']) assert.equal(values[name], '')
    assert.equal(values.RESETTABLE, existing ? '' : 'default')
    assert.equal(values.PG_URI, existing ? '' : 'postgres://localhost/example')
    assert.equal(values.ZERO, '0')
    assert.equal(values.FALSE, 'false')
    assert.ok(!Object.hasOwn(values, 'COMMENTED'))
    if (existing) {
      assert.equal(values.EXTRA, '')
      assert.ok(after.startsWith(existing.replace('HOST=" "', 'HOST=localhost')))
    }
    assert.deepEqual(await setupEnvironment({ root, nonInteractive: true, log() {} }), {
      changed: false,
    })
    assert.equal(await readFile(filename, 'utf8'), after)
    assert.deepEqual((await readdir(root)).sort(), ['.env', '.env.example'])
  }
})

test('required empty defaults refuse automatic saves without changing an existing file', async (t) => {
  for (const existing of [undefined, 'OPTIONAL=kept\nREQUIRED=" "\n']) {
    for (const nonInteractive of [true, false]) {
      const root = await fixture(
        t,
        'OPTIONAL=\n# @env {"required":true}\nREQUIRED=\nNEW=default\n',
        existing,
      )
      await assert.rejects(
        setupEnvironment({ root, nonInteractive, ...questions({ Parcours: '2', Créer: 'o' }) }),
        /Aucune valeur disponible pour REQUIRED/,
      )
      if (existing) assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
      assert.deepEqual(
        (await readdir(root)).sort(),
        existing ? ['.env', '.env.example'] : ['.env.example'],
      )
    }
  }
})

test('guided required fields retry empty answers and optional types still reject invalid values', async (t) => {
  const root = await fixture(t, '# @env {"required":true}\nREQUIRED=\nOPTIONAL=\n')
  const answers = [RESET_TO_DEFAULT, '', ' ', 'synthetic-value']
  const ui = questions({ REQUIRED: () => answers.shift(), Créer: 'o' })
  await setupEnvironment({ root, ...ui })
  assert.equal(
    parseEnv(await readFile(path.join(root, '.env'), 'utf8')).REQUIRED,
    'synthetic-value',
  )
  assert.equal(ui.prompts.filter(({ prompt }) => prompt === 'REQUIRED').length, 4)
  for (const [metadata, value] of [
    [{ type: 'integer' }, 'invalid'],
    [{ type: 'boolean' }, 'maybe'],
    [{ type: 'select', options: ['local'] }, 'remote'],
  ]) {
    const invalid = await fixture(t, `# @env ${JSON.stringify(metadata)}\nVALUE=${value}\n`)
    await assert.rejects(setupEnvironment({ root: invalid, nonInteractive: true, log() {} }))
    assert.deepEqual(await readdir(invalid), ['.env.example'])
  }
})

test('the CLI completes or creates a file without a terminal and fails promptly when a value is missing', async (t) => {
  const example =
    '# === Local ===\n# Model note\nCURRENT=default\n# @env {"required":true}\nFILL=ready\nNEW=ready\nOPTIONAL=\n# COMMENTED=\n'
  const existing =
    '# Local note\n# === Local ===\nCURRENT=custom # keep inline\nFILL=\nEXTRA=local\n'
  const root = await fixture(t, example, existing)
  await mkdir(path.join(root, 'scripts'))
  const script = path.join(await realpath(root), 'scripts/env-setup.mjs')
  await copyFile(new URL('./env-setup.mjs', import.meta.url), script)
  await symlink(
    fileURLToPath(new URL('../node_modules', import.meta.url)),
    path.join(root, 'node_modules'),
    'junction',
  )
  const run = (flag = '--non-interactive') =>
    spawnSync(process.execPath, [script, flag], {
      encoding: 'utf8',
      input: '',
      timeout: 5000,
      env: { ...process.env, TERM: 'dumb' },
    })

  const filename = path.join(root, '.env')
  let result = run()
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  const updated = await readFile(filename, 'utf8')
  assert.deepEqual(
    { ...parseEnv(updated) },
    { CURRENT: 'custom', FILL: 'ready', NEW: 'ready', OPTIONAL: '', EXTRA: 'local' },
  )
  assert.match(updated, /^# Local note$/m)
  assert.match(updated, /^CURRENT=custom # keep inline$/m)
  assert.doesNotMatch(result.stdout, /Souhaitez-vous|Voulez-vous/)
  assert.equal(run().status, 0)
  assert.equal(await readFile(filename, 'utf8'), updated)

  await rm(filename)
  result = run('-ni')
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(parseEnv(await readFile(filename, 'utf8')), parseEnv(example))

  await writeFile(
    path.join(root, '.env.example'),
    `${example}# @env {"required":true}\nREQUIRED=\n`,
  )
  for (const previous of [undefined, existing]) {
    await rm(filename, { force: true })
    if (previous !== undefined) await writeFile(filename, previous)
    result = run()
    assert.ifError(result.error)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Aucune valeur disponible pour REQUIRED/)
    if (previous === undefined) assert.ok(!(await readdir(root)).includes('.env'))
    else assert.equal(await readFile(filename, 'utf8'), previous)
  }
})

test('noninteractive completion preserves existing section titles, blank lines and CRLF', async (t) => {
  const example = '# === Main ===\nCURRENT=default\nNEW=ready\n'
  const existing =
    '# === Notes locales ===\r\n# Commentaire seul\r\n\r\n\r\n# === Main ===\r\nCURRENT=custom # conservé\r\n\r\n# === Autres notes ===\r\n# Dernière note\r\n'
  const root = await fixture(t, example, existing)
  await setupEnvironment({ root, nonInteractive: true, log() {} })
  const actual = await readFile(path.join(root, '.env'), 'utf8')
  assert.ok(actual.startsWith(existing))
  assert.equal(actual, `${existing}\r\n# === Main ===\r\nNEW=ready\r\n`)
  await setupEnvironment({ root, nonInteractive: true, log() {} })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), actual)
})

test('terminal questions mask secret input and abort cleanly on Ctrl+C', async (t) => {
  const tty = terminal(t)
  const secret = 'synthetic-password-never-echoed'
  const question = tty.ui.ask('Mot de passe', { secret: true, hasValue: true, resettable: true })
  assert.match(
    tty.transcript(),
    /Mot de passe \(Valeur masquée · \[Ctrl\+R\] pour restaurer la valeur par défaut · \[Entrée\] pour conserver\)\n[^\n]*•••••/,
  )
  tty.input.write(`${secret}\r`)
  assert.equal(await question, secret)
  assert.match(tty.transcript(), /Mot de passe/)
  assert.ok(!tty.transcript().includes(secret))
  const interrupted = assert.rejects(tty.ui.ask('Confirmation', { type: 'confirm' }), {
    name: 'AbortError',
  })
  tty.input.write('\x03')
  await interrupted
})

test('terminal questions keep labels and defaults visible when editing successive answers', async (t) => {
  const tty = terminal(t)
  const host = tty.ui.ask('PG_HOST', { placeholder: 'localhost', defaultValue: 'localhost' })
  assert.match(tty.transcript(), /PG_HOST[\s\S]*localhost/)
  tty.input.write('abc\x7f')
  assert.match(tty.transcript(), /ab/)
  tty.input.write('\r')
  assert.equal(await host, 'ab')
  const port = tty.ui.ask('PG_PORT', { placeholder: '5432', defaultValue: '5432' })
  assert.match(tty.transcript(), /PG_PORT[\s\S]*5432/)
  tty.input.write('\r')
  assert.equal(await port, '5432')
})

test('the repository template creates a complete file and can then be checked without rewriting it', async (t) => {
  const example = await readFile(new URL('../.env.example', import.meta.url), 'utf8')
  const root = await fixture(t, example)
  await setupEnvironment({ root, ...questions({ Parcours: '2', Créer: 'o' }) })
  const actual = await readFile(path.join(root, '.env'), 'utf8')
  assert.deepEqual(parseEnv(actual), parseEnv(example))
  await setupEnvironment({ root, ...questions({ Parcours: '4' }) })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), actual)
})

test('an invalid port is retried in place without discarding the other answers', async (t) => {
  const root = await fixture(t)
  const ports = ['not-a-port', '70000', '15432']
  const ui = questions({ PG_DB: 'fictive_database', PG_PORT: () => ports.shift(), Créer: 'o' })
  await setupEnvironment({ root, ...ui })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.PG_PORT, '15432')
  assert.equal(values.PG_DB, 'fictive_database')
  assert.equal(ui.prompts.filter((prompt) => prompt.prompt.startsWith('PG_PORT')).length, 3)
})

test('default mode honors explicit template URIs and independent S3 credentials', async (t) => {
  const example =
    template.replace(
      'PG_URI=postgres://user:pass@localhost:5432/ban',
      'PG_URI=postgresql://reference.invalid/custom?sslmode=require',
    ) +
    '\nRUSTFS_API_PORT=9000\nRUSTFS_SECRET_KEY=synthetic-local\nEXPORT_S3_ENDPOINT=https://storage.example.test\nEXPORT_S3_SECRET_ACCESS_KEY=synthetic-independent\n'
  const root = await fixture(t, example)
  await setupEnvironment({ root, ...questions({ Parcours: '2', Créer: 'o' }) })
  assert.deepEqual(parseEnv(await readFile(path.join(root, '.env'), 'utf8')), parseEnv(example))
})

test('guided partial mode fills only missing fields, merges sections and lists extras in file order', async (t) => {
  const example = '# === RustFS ===\nPORT=9000\nNEW=default\n# === Exports ===\nSTORE=s3\n'
  const existing =
    '# === RustFS ===\r\nPORT=9100\r\nZ_EXTRA=z\r\n\r\n# === Exports ===\r\nSTORE=s3\r\n\r\n# === RustFS ===\r\n# Ancien complément\r\nA_EXTRA=a\r\nZ_EXTRA=z\r\n'
  const root = await fixture(t, example, existing)
  const ui = questions({
    Parcours: '3',
    PORT: '9200',
    NEW: 'chosen',
    Enregistrer: 'o',
    'Voulez-vous conserver': 'non',
  })
  assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
  assert.match(ui.logs[0], /1 variable.*manquante.* · 2 variable.*supplémentaire/)
  assert.deepEqual(
    ui.prompts[0].options.map(({ label }) => label),
    [
      'Guidé - Complet',
      'Guidé - Partiel',
      'Compléter les variables manquantes avec les valeurs par défaut',
    ],
  )
  assert.deepEqual(
    ui.prompts.map(({ prompt }) => prompt),
    [
      'Parcours',
      'NEW',
      'Variables supplémentaires',
      'Enregistrer les modifications dans .env ?',
      'Voulez-vous conserver les commentaires dans le fichier .env ?',
    ],
  )
  assert.deepEqual(ui.prompts.find(({ type }) => type === 'multiselect').initialValues, [
    'Z_EXTRA',
    'A_EXTRA',
  ])
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.equal(
    after,
    '# === RustFS ===\r\nPORT=9100\r\nNEW=chosen\r\n\r\n# === Exports ===\r\nSTORE=s3\r\n\r\n# === Variable(s) supplémentaire(s) ===\r\nZ_EXTRA=z\r\nA_EXTRA=a\r\nZ_EXTRA=z\r\n',
  )
})

test('connection changes update generated URIs in their section and preserve customized URIs', async (t) => {
  const example = `# === PostgreSQL ===
PG_HOST=localhost
PG_PORT=5432
PG_DB=ban
PG_URI=postgres://localhost:5432/ban
PG_URL=postgres://localhost:5432/ban?schema=ban
# === RabbitMQ ===
RABBITMQ_HOST=localhost
RABBITMQ_PORT=5672
RABBIT_URL=amqp://localhost:5672/test
`
  const existing = example.replace(
    'PG_URL=postgres://localhost:5432/ban?schema=ban',
    'PG_URL=postgres://custom.invalid/base?schema=private',
  )
  const root = await fixture(t, example, existing)
  const ui = questions({ PG_PORT: '15432', RABBITMQ_PORT: '15672', Enregistrer: 'o' })
  assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
  const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
  assert.equal(values.PG_URI, 'postgres://localhost:15432/ban')
  assert.equal(values.PG_URL, 'postgres://custom.invalid/base?schema=private')
  assert.equal(values.RABBIT_URL, 'amqp://localhost:15672/test')
  assert.ok(!ui.prompts.some(({ prompt }) => ['PG_URI', 'PG_URL', 'RABBIT_URL'].includes(prompt)))
  assert.deepEqual(
    ui.logs.filter((message) => message.trim() === 'PostgreSQL'),
    ['\nPostgreSQL'],
  )
  assert.ok(
    ui.logs.some((message) => message.includes('URI personnalisées') && message.includes('PG_URL')),
  )
  assert.ok(!ui.logs.join('\n').includes('custom.invalid'))
})

test('repairing invalid historical connection parameters preserves existing URIs', async (t) => {
  const example = `${template}MONGO_HOST=localhost\nMONGO_PORT=27017\nMONGO_DB=ban\nMONGO_URI=mongodb://localhost:27017/ban\nRABBITMQ_HOST=localhost\nRABBITMQ_PORT=5672\nRABBIT_URL=amqp://localhost:5672/test\n`
  for (const [parameter, invalid, uris] of [
    ['PG_HOST', 'localhost/other', ['PG_URI', 'PG_URL']],
    ['MONGO_HOST', 'localhost?other', ['MONGO_URI']],
    ['RABBITMQ_HOST', 'localhost#other', ['RABBIT_URL']],
    ['PG_DB', 'ban?other', ['PG_URI', 'PG_URL']],
  ]) {
    const defaults = parseEnv(example)
    const existing = example.replace(
      `${parameter}=${defaults[parameter]}\n`,
      `${parameter}='${invalid}'\n`,
    )
    const root = await fixture(t, example, existing)
    const ui = questions({ [parameter]: defaults[parameter], Enregistrer: 'o' })
    assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
    const values = parseEnv(await readFile(path.join(root, '.env'), 'utf8'))
    assert.equal(values[parameter], defaults[parameter])
    for (const name of uris) {
      assert.equal(values[name], defaults[name])
      assert.ok(
        ui.logs.some((message) => message.includes('URI personnalisées') && message.includes(name)),
      )
    }
    assert.ok(!ui.logs.join('\n').includes('postgres://'))
  }
})

async function interactiveFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ban-env-ui-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(
    path.join(root, '.env.example'),
    `# === Connexions fictives ===
PG_HOST=localhost
PG_PORT=5432
PG_PASSWORD=synthetic-default-secret
# @env {"type":"select","options":["s3","local","both"]}
EXPORT_STORAGE=s3
# @env {"type":"boolean"}
EXPORT_S3_FORCE_PATH_STYLE=true
# === Groupe choisi ===
# EXTRA=default-extra
# === Groupe ignoré ===
# IGNORED=default-ignored
`,
  )
  return root
}

function terminal(t) {
  // Readline désactive l’édition des champs lorsque TERM vaut « dumb ».
  const previousTerm = process.env.TERM
  process.env.TERM = 'xterm-256color'
  t.after(() => {
    if (previousTerm === undefined) delete process.env.TERM
    else process.env.TERM = previousTerm
  })
  const input = new PassThrough()
  input.isTTY = true
  input.setRawMode = (enabled) => {
    input.isRaw = enabled
  }
  let transcript = ''
  const output = new Writable({
    write(chunk, _encoding, done) {
      transcript += chunk
      done()
    },
  })
  output.isTTY = true
  output.columns = 120
  output.rows = 40
  const ui = interactiveQuestions(input, output)
  t.after(() => {
    input.write('\x03')
    input.end()
  })
  let position = transcript.length
  return {
    ui,
    input,
    run(root) {
      return setupEnvironment({ root, ask: ui.ask, log: ui.log })
    },
    transcript: () => stripVTControlCharacters(transcript),
    async reply(message, keys) {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (stripVTControlCharacters(transcript.slice(position)).includes(message)) {
          position = transcript.length
          input.write(keys)
          return
        }
        await setTimeout(5)
      }
      assert.fail(`Question attendue : ${message}`)
    },
  }
}

test('interactive setup supports arrow selection, enumerations and masked input before saving', {
  timeout: 5000,
}, async (t) => {
  const root = await interactiveFixture(t)
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Comment créer le fichier .env ?', '\r')
  await tty.reply('PG_HOST', 'abc\x7f\r')
  await tty.reply('PG_PORT', '70000\r')
  await tty.reply('Port invalide', '\r')
  await tty.reply('PG_PASSWORD', 'synthetic-private-input\r')
  await tty.reply('EXPORT_STORAGE', '\x1b[B\r')
  await tty.reply('EXPORT_S3_FORCE_PATH_STYLE', '\x1b[B\r')
  await tty.reply('Créer .env', '\r')
  await tty.reply('Voulez-vous conserver les commentaires', '\r')
  assert.deepEqual(await task, { changed: true })

  const content = await readFile(path.join(root, '.env'), 'utf8')
  const values = parseEnv(content)
  assert.equal(values.PG_HOST, 'ab')
  assert.equal(values.PG_PORT, '5432')
  assert.equal(values.PG_PASSWORD, 'synthetic-private-input')
  assert.equal(values.EXPORT_STORAGE, 'local')
  assert.equal(values.EXPORT_S3_FORCE_PATH_STYLE, 'false')
  assert.ok(!Object.hasOwn(values, 'EXTRA'))
  assert.doesNotMatch(content, /^# EXTRA=default-extra$/m)
  assert.ok(!Object.hasOwn(values, 'IGNORED'))
  assert.doesNotMatch(content, /^# IGNORED=default-ignored$/m)
  assert.ok(!tty.transcript().includes('synthetic-private-input'))
  assert.ok(!tty.transcript().includes('synthetic-default-secret'))
})

test('interactive setup accepts an explicit refusal without asking about commented variables', {
  timeout: 5000,
}, async (t) => {
  const root = await interactiveFixture(t)
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Comment créer le fichier .env ?', '\r')
  for (const field of [
    'PG_HOST',
    'PG_PORT',
    'PG_PASSWORD',
    'EXPORT_STORAGE',
    'EXPORT_S3_FORCE_PATH_STYLE',
  ])
    await tty.reply(field, '\r')
  await tty.reply('Créer .env', '\x1b[C\r')
  assert.deepEqual(await task, { changed: false })
  assert.deepEqual(await readdir(root), ['.env.example'])
  assert.match(tty.transcript(), /Annulé/)
})

test('interactive cleanup unchecks extra variables and keeps their values out of the terminal', {
  timeout: 5000,
}, async (t) => {
  const root = await fixture(
    t,
    'CURRENT=default\n# STANDBY=future\n',
    '# Commentaire local\nCURRENT=custom # commentaire de fin\nOLD=synthetic-private-value\nSTANDBY=reserved\n',
  )
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\r')
  await tty.reply('Variables supplémentaires', ' \r')
  await tty.reply('Enregistrer les modifications', '\r')
  await tty.reply('Voulez-vous conserver les commentaires', '\r')
  assert.deepEqual(await task, { changed: true })
  assert.equal(
    await readFile(path.join(root, '.env'), 'utf8'),
    '# Commentaire local\nCURRENT=custom # commentaire de fin\n\n# === Variable(s) supplémentaire(s) ===\nSTANDBY=reserved\n',
  )
  assert.doesNotMatch(tty.transcript(), /CURRENT \(\[Ctrl\+R\]/)
  assert.ok(!tty.transcript().includes('synthetic-private-value'))
})

test('keeping a complete file exits without a write, and saving follows template order', async (t) => {
  const example = '# === Z ===\nZ2=default\nZ1=default\n# === A ===\nA1=default\n'
  const existing =
    '# === A ===\r\nA1=local\r\n\r\n# === Z ===\r\n# À garder avec Z1\r\nZ1=local # commentaire\r\nZ2=first\r\nZ2=effective\r\n'
  const root = await fixture(t, example, existing)
  const keep = questions({ Parcours: '4' })
  assert.deepEqual(await setupEnvironment({ root, ...keep }), { changed: false })
  assert.deepEqual(
    keep.prompts.map(({ prompt }) => prompt),
    [
      'Parcours',
      'Voulez-vous retirer les commentaires et réorganiser les sections du fichier .env ?',
    ],
  )
  assert.equal(keep.prompts[0].initialValue, '4')
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)

  await setupEnvironment({
    root,
    ...questions({ A1: 'edited', Enregistrer: 'o', 'Voulez-vous conserver': 'non' }),
  })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.match(
    after,
    /^# === Z ===\r\nZ2=first\r\nZ2=effective\r\nZ1=local\r\n\r\n# === A ===\r\nA1=edited\r\n/,
  )
  assert.deepEqual({ ...parseEnv(after) }, { Z2: 'effective', Z1: 'local', A1: 'edited' })
})

test('Ctrl+C during interactive cleanup leaves the original file untouched', {
  timeout: 5000,
}, async (t) => {
  const existing = 'CURRENT=custom\nOLD=synthetic-private-value\n'
  const root = await fixture(t, 'CURRENT=default\n', existing)
  const tty = terminal(t)
  const task = tty.run(root)
  const rejected = assert.rejects(task, { name: 'AbortError' })
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\r')
  await tty.reply('Variables supplémentaires', '\x03')
  await rejected
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
})

test('interactive editing prefills current choices and resets individual fields with Ctrl+R', {
  timeout: 5000,
}, async (t) => {
  const example = `HOST=localhost
KEEP=template
# @env {"type":"boolean"}
FLAG=true
# @env {"type":"select","options":["s3","local","both"]}
CHOICE=s3
# @env {"type":"password"}
PRIVATE=synthetic-default
`
  const existing =
    'HOST=development\nKEEP=kept\nFLAG=false\nCHOICE=local\nPRIVATE=synthetic-current\n'
  const root = await fixture(t, example, existing)
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\x1b[A\r')
  await tty.reply('HOST', '\x15edited\r')
  await tty.reply('KEEP', '\r')
  await tty.reply('FLAG', '\x12')
  await tty.reply('CHOICE', '\x1b[B\r')
  await tty.reply('PRIVATE', '\x12')
  await tty.reply('Enregistrer les modifications', '\r')
  assert.deepEqual(await task, { changed: true })
  assert.doesNotMatch(tty.transcript(), /Voulez-vous conserver les commentaires/)
  assert.deepEqual(
    { ...parseEnv(await readFile(path.join(root, '.env'), 'utf8')) },
    { HOST: 'edited', KEEP: 'kept', FLAG: 'true', CHOICE: 'both', PRIVATE: 'synthetic-default' },
  )
  assert.ok(!tty.transcript().includes('synthetic-current'))
  assert.ok(!tty.transcript().includes('synthetic-default'))
})

test('Ctrl+R applies to the current text field and releases its keyboard listener', {
  timeout: 5000,
}, async (t) => {
  const root = await fixture(t, 'FIRST=default\nSECOND=default\n', 'FIRST=custom\nSECOND=kept\n')
  const tty = terminal(t)
  const listenersBefore = tty.input.listenerCount('keypress')
  const task = tty.run(root)
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\x1b[A\r')
  await tty.reply('FIRST', '\x12')
  await tty.reply('SECOND', '\r')
  await tty.reply('Enregistrer les modifications', '\r')
  assert.deepEqual(await task, { changed: true })
  assert.doesNotMatch(tty.transcript(), /Voulez-vous conserver les commentaires/)
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), 'FIRST=default\nSECOND=kept\n')
  assert.equal(tty.input.listenerCount('keypress'), listenersBefore)
})

test('interactive multiline values remain editable without being submitted during prefill', {
  timeout: 5000,
}, async (t) => {
  const existing = "MULTI='first\nsecond' # commentaire\n"
  const root = await fixture(t, 'MULTI=default\n', existing)
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\x1b[A\r')
  await tty.reply('MULTI', '\r\r')
  await tty.reply('Voulez-vous retirer les commentaires', '\r')
  assert.deepEqual(await task, { changed: false })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), existing)
})

test('accepting comment removal saves a complete file without asking to edit its values', {
  timeout: 5000,
}, async (t) => {
  const clean =
    "# === Local ===\r\nFIRST=local\r\nMULTI='first\r\n\r\n# === Inside value ===\r\nlast'\r\n\r\n# === Other ===\r\nFLAG=on\r\n"
  const existing =
    "\r\n \t\r\n# Local note\r\n# === Empty ===\r\n# DORMANT=off\r\n# === Local ===\r\n\r\nMULTI='first\r\n\r\n# === Inside value ===\r\nlast' # inline note\r\n\r\nFIRST=local\r\n\r\n \r\n\r\n# === Other ===\r\n\r\nFLAG=on\r\n\r\n\r\n"
  const root = await fixture(
    t,
    '# === Local ===\nFIRST=default\nMULTI=default\n# === Other ===\nFLAG=off\n',
    existing,
  )
  const tty = terminal(t)
  const task = tty.run(root)
  await tty.reply('Que souhaitez-vous faire avec le fichier .env ?', '\r')
  await tty.reply('Voulez-vous retirer les commentaires', '\x1b[D\r')
  assert.deepEqual(await task, { changed: true })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), clean)
  assert.doesNotMatch(tty.transcript(), /MULTI \(\[Ctrl\+R\]|Enregistrer les modifications/)
  const next = questions({ Parcours: '4' })
  assert.deepEqual(await setupEnvironment({ root, ...next }), { changed: false })
  assert.equal(next.prompts.length, 1)
})

test('interactive cancellation interrupts lists, fields and confirmations without writing', {
  timeout: 5000,
}, async (t) => {
  for (const stop of ['mode', 'text', 'secret', 'storage', 'save', 'comments']) {
    const root = await interactiveFixture(t)
    const tty = terminal(t)
    const task = tty.run(root)
    const rejected = assert.rejects(task, { name: 'AbortError' })
    const steps = [
      ['mode', 'Comment créer le fichier .env ?', '\r'],
      ['text', 'PG_HOST', '\r'],
      ['port', 'PG_PORT', '\r'],
      ['secret', 'PG_PASSWORD', '\r'],
      ['storage', 'EXPORT_STORAGE', '\r'],
      ['boolean', 'EXPORT_S3_FORCE_PATH_STYLE', '\r'],
      ['save', 'Créer .env', '\r'],
      ['comments', 'Voulez-vous conserver les commentaires', '\r'],
    ]
    for (const [step, message, keys] of steps) {
      await tty.reply(message, step === stop ? '\x03' : keys)
      if (step === stop) break
    }
    await rejected
    assert.deepEqual(await readdir(root), ['.env.example'])
  }
})
