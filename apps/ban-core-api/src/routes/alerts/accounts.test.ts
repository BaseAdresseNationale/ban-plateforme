import { createHash } from 'node:crypto'

import { expect, it } from 'vitest'

import {
  authenticateAccount,
  createSessionReader,
  loadAccounts,
  parseAccounts,
} from './accounts.js'

const token = 'f'.repeat(36)
const row = {
  id: 'technical-fixture',
  role: 'user',
  tokenSha256: createHash('sha256').update(token).digest('hex'),
}
it('authenticates named technical accounts independently from producers', () => {
  const accounts = parseAccounts([row])
  expect(authenticateAccount(`Token ${token}`, accounts)).toEqual(row)
  expect(authenticateAccount(`Token ${'x'.repeat(36)}`, accounts)).toBeUndefined()
  expect(authenticateAccount(undefined, accounts)).toBeUndefined()
})
it('rejects invalid roles, duplicates, unknown keys and reuse of internal secrets', () => {
  for (const rows of [
    [row, row],
    [row, { ...row, id: 'other' }],
    [{ ...row, role: 'root' }],
    [{ ...row, extra: true }],
  ])
    expect(() => parseAccounts(rows)).toThrow('configuration')
  expect(() => parseAccounts([row], [token])).toThrow('configuration')
  expect(
    parseAccounts([{ ...row, tokenSha256: row.tokenSha256.toUpperCase() }])[0].tokenSha256,
  ).toBe(row.tokenSha256)
})
it('sanitizes file errors and supports disabled account configuration', async () => {
  expect(await loadAccounts(undefined)).toEqual([])
  await expect(loadAccounts('/not-present/sensitive-fixture')).rejects.toThrow(
    /^Invalid report account configuration$/,
  )
})

it('looks up only a digest and fails closed on invalid or inconsistent session results', async () => {
  const owner = { sub: 'session-owner', email: 'owner@example.test' }
  const lookup = (rows: Record<string, unknown>[]) =>
    createSessionReader({
      async query(sql, values) {
        expect(sql).toContain('UPDATE ban.session')
        expect(values).toEqual([row.tokenSha256])
        return { rows }
      },
    })(token)
  expect(await lookup([owner])).toEqual({ id: owner.sub, email: owner.email })
  expect(await lookup([])).toBeUndefined()
  await expect(lookup([owner, owner])).rejects.toThrow('Invalid session owner')
  await expect(lookup([{ ...owner, sub: null }])).rejects.toThrow('Invalid session owner')
})
