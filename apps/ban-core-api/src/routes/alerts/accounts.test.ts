import { createHash } from 'node:crypto'

import { expect, it } from 'vitest'

import { authenticateAccount, loadAccounts, parseAccounts } from './accounts.js'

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
