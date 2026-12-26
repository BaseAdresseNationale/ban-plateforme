import { expect, it, vi } from 'vitest'

import { createCurrentRevisionReader } from './current-revisions.js'

const baseUrl = 'http://depot.invalid/api/'
const json = (body: unknown) => new Response(JSON.stringify(body))
it.each([
  [{ codeCommune: '2A999', id: 'revision-fictional', publishedAt: null }],
  { data: [{ codeCommune: '2A999', id: 'revision-fictional' }] },
  { revisions: [{ codeCommune: '2A999', id: 'revision-fictional' }] },
])('accepts the historical response wrappers and builds the fixed URL', async (body) => {
  const fetch = vi.fn().mockResolvedValue(json(body))
  const result = await createCurrentRevisionReader({ baseUrl, fetch })()
  expect([...result]).toEqual([['2A999', { id: 'revision-fictional', publishedAt: null }]])
  expect(String(fetch.mock.calls[0][0])).toBe('http://depot.invalid/api/current-revisions')
  expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error' })
})
it('normalizes numeric COG and revision identifiers without losing distinct communes', async () => {
  const fetch = vi.fn().mockResolvedValue(
    json([
      { codeCommune: 1000, id: 17, publishedAt: '2026-01-01T00:00:00Z' },
      { codeCommune: '2B999', id: 'second' },
    ]),
  )
  expect([...(await createCurrentRevisionReader({ baseUrl, fetch })()).keys()]).toEqual([
    '01000',
    '2B999',
  ])
})
it('coalesces requests, caches success, and treats a recognized empty list as authoritative', async () => {
  let now = 0
  const fetch = vi.fn().mockResolvedValue(json([]))
  const read = createCurrentRevisionReader({ baseUrl, fetch, now: () => now, ttlMs: 100 })
  const [left, right] = await Promise.all([read(), read()])
  expect(left).toBe(right)
  expect(left.size).toBe(0)
  await read()
  expect(fetch).toHaveBeenCalledTimes(1)
  now = 101
  fetch.mockResolvedValue(json([]))
  await read()
  expect(fetch).toHaveBeenCalledTimes(2)
})
it.each([
  null,
  {},
  { data: {} },
  [null],
  [{ codeCommune: '2A999' }],
  [{ codeCommune: '2A999', id: null }],
  [{ codeCommune: '2A999', id: ' ' }],
  [{ codeCommune: '2A999', id: 'r', publishedAt: 'bad-date' }],
  [{ codeCommune: '96001', id: 'r' }],
  [
    { codeCommune: '2A999', id: 'a' },
    { codeCommune: '2A999', id: 'b' },
  ],
])('refuses malformed or ambiguous replies instead of declaring absence: %j', async (body) => {
  const fetch = vi.fn().mockImplementation(async () => json(body))
  const read = createCurrentRevisionReader({ baseUrl, fetch })
  await expect(read()).rejects.toThrow('unavailable')
  await expect(read()).rejects.toThrow('unavailable')
  expect(fetch).toHaveBeenCalledTimes(2)
})
it('does not cache transport, HTTP, JSON, or oversized failures', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('private endpoint and credential'))
    .mockResolvedValueOnce(new Response('private', { status: 503 }))
    .mockResolvedValueOnce(new Response('invalid-json'))
    .mockResolvedValueOnce(json(['too-large']))
    .mockResolvedValueOnce(json([]))
  const read = createCurrentRevisionReader({ baseUrl, fetch, maximumBytes: 10 })
  for (let attempt = 0; attempt < 4; attempt++)
    await expect(read()).rejects.toThrow('Current revisions unavailable')
  expect((await read()).size).toBe(0)
  expect(fetch).toHaveBeenCalledTimes(5)
})
it('does not serve an expired successful cache as fresh after a failure', async () => {
  let now = 0
  const fetch = vi.fn().mockResolvedValueOnce(json([])).mockRejectedValueOnce(new Error('offline'))
  const read = createCurrentRevisionReader({ baseUrl, fetch, now: () => now, ttlMs: 10 })
  await read()
  now = 11
  await expect(read()).rejects.toThrow('unavailable')
})
it.each([
  'file:///secret',
  'https://user:credential@depot.invalid',
  'http://[credential',
  'https://depot.invalid/?secret',
])('sanitizes invalid URLs', (baseUrl) => {
  expect(() => createCurrentRevisionReader({ baseUrl })).toThrow(
    'Invalid current revision service configuration',
  )
})

it.each([' 2A999 ', '96001', null, ['2A999'], 1000.5])(
  'rejects the entire mixed reply for an invalid COG %j and retries without a partial cache',
  async (codeCommune) => {
    const valid = { codeCommune: '2B999', id: 'other' }
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json([valid, { codeCommune, id: 'current' }]))
      .mockResolvedValueOnce(json([valid, { codeCommune: '2A999', id: 'current' }]))
    const read = createCurrentRevisionReader({ baseUrl, fetch })
    await expect(read()).rejects.toThrow('unavailable')
    const recovered = await read()
    expect([...recovered.keys()]).toEqual(['2B999', '2A999'])
    expect(await read()).toBe(recovered)
    expect(fetch).toHaveBeenCalledTimes(2)
  },
)
