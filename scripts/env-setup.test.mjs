import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

import { setupEnvironment, terminalQuestions } from './env-setup.mjs'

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
      for (const [prefix, answer] of Object.entries(answers))
        if (prompt.startsWith(prefix)) return typeof answer === 'function' ? answer() : answer
      return ''
    },
    log: (message) => logs.push(message),
  }
}

test('default creation copies optional documentation, requires confirmation and is idempotent', async (t) => {
  const root = await fixture(t)
  const ui = questions({ Parcours: '2', Créer: 'oui' })
  assert.deepEqual(await setupEnvironment({ root, ...ui }), { changed: true })
  const actual = await readFile(path.join(root, '.env'), 'utf8')
  assert.deepEqual(parseEnv(actual), parseEnv(template))
  assert.match(actual, /# OPTIONAL=/)
  assert.match(actual, /# DOWNLOAD_MODE=ask/)
  if (process.platform !== 'win32')
    assert.equal((await stat(path.join(root, '.env'))).mode & 0o777, 0o600)
  assert.deepEqual(await setupEnvironment({ root, ...questions({ Parcours: '2' }) }), {
    changed: false,
  })
  assert.equal(await readFile(path.join(root, '.env'), 'utf8'), actual)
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

test('updates preserve comments, unknown variables, multiline values and every existing nonempty value', async (t) => {
  const existing =
    "# Configuration privée fictive\nPG_HOST=other-host\nPG_PASSWORD='synthetic:# value'\nPG_URL=postgres://custom.invalid/base?schema=private\nEXTRA='first\nPG_PORT=not-an-assignment\nlast'\n"
  const root = await fixture(t, template, existing)
  await setupEnvironment({ root, ...questions({ Parcours: '2', Enregistrer: 'oui' }) })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.ok(after.startsWith(existing))
  const values = parseEnv(after)
  for (const [name, value] of Object.entries(parseEnv(existing))) assert.equal(values[name], value)
  assert.equal(values.PG_PORT, '5432')
  assert.equal(new URL(values.PG_URI).hostname, 'other-host')
  assert.match(after, /# OPTIONAL=/)
  assert.equal((after.match(/^PG_HOST=/gm) ?? []).length, 1)
})

test('blank existing values remain intact unless their repair is explicitly accepted', async (t) => {
  const existing = 'PG_USER= # intention explicite\nPG_PASSWORD=\n'
  const root = await fixture(t, template, existing)
  await setupEnvironment({ root, ...questions({ Parcours: '2', Enregistrer: 'o' }) })
  assert.ok((await readFile(path.join(root, '.env'), 'utf8')).startsWith(existing))
  const second = await fixture(t, template, existing)
  await setupEnvironment({
    root: second,
    ...questions({ Parcours: '2', Compléter: 'oui', Enregistrer: 'o' }),
  })
  const after = await readFile(path.join(second, '.env'), 'utf8')
  const values = parseEnv(after)
  assert.equal(values.PG_USER, 'user')
  assert.equal(values.PG_PASSWORD, 'pass')
  assert.equal(new URL(values.PG_URL).username, 'user')
  assert.match(after, /# intention explicite/)
})

test('an optional group can be configured explicitly and empty optional values stay commented', async (t) => {
  const root = await fixture(t)
  await setupEnvironment({
    root,
    ...questions({
      'Configurer des': 'o',
      'Configurer les options': 'o',
      DOWNLOAD_MODE: 'never',
      Créer: 'oui',
    }),
  })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  const values = parseEnv(after)
  assert.equal(values.DOWNLOAD_MODE, 'never')
  assert.ok(!Object.hasOwn(values, 'OPTIONAL'))
  assert.match(after, /^# OPTIONAL=$/m)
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
  await setupEnvironment({ root, ...questions({ Parcours: '2', Enregistrer: 'o' }) })
  const after = await readFile(path.join(root, '.env'), 'utf8')
  assert.ok(after.startsWith(existing))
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

test('the CLI exposes help but rejects piped input before reading local configuration', () => {
  const filename = fileURLToPath(new URL('./env-setup.mjs', import.meta.url))
  for (const args of [['--help'], [], ['--unknown']]) {
    const result = spawnSync(process.execPath, [filename, ...args], { encoding: 'utf8', input: '' })
    assert.equal(result.status, args[0] === '--help' ? 0 : 1)
    assert.match(result.stdout + result.stderr, /env:setup|Option inconnue/)
  }
})

test('terminal questions mask secret input and abort cleanly on Ctrl+C', async (t) => {
  const input = new PassThrough()
  input.isTTY = true
  input.setRawMode = () => {}
  let transcript = ''
  const output = new Writable({
    write(chunk, _encoding, done) {
      transcript += chunk
      done()
    },
  })
  output.isTTY = true
  output.columns = 100
  const terminal = terminalQuestions(input, output)
  t.after(() => terminal.close())
  const secret = 'synthetic-password-never-echoed'
  const question = terminal.ask('Mot de passe : ', { secret: true })
  input.write(`${secret}\r`)
  assert.equal(await question, secret)
  assert.match(transcript, /Mot de passe/)
  assert.ok(!transcript.includes(secret))
  const interrupted = terminal.ask('Confirmation : ')
  input.write('\x03')
  await assert.rejects(interrupted, { name: 'AbortError' })
})

test('the repository template creates a complete file and can then be checked without rewriting it', async (t) => {
  const example = await readFile(new URL('../.env.example', import.meta.url), 'utf8')
  const root = await fixture(t, example)
  await setupEnvironment({ root, ...questions({ Parcours: '2', Créer: 'o' }) })
  const actual = await readFile(path.join(root, '.env'), 'utf8')
  assert.deepEqual(parseEnv(actual), parseEnv(example))
  await setupEnvironment({ root, ...questions({ Parcours: '2' }) })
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
