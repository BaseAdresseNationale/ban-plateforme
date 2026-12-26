import { expect, it, vi } from 'vitest'

import {
  computeCommuneStatus,
  createCommuneStatusService,
  createRevisionStatusReader,
  requestedCogs,
} from './commune-status.js'
import type { PublishedCommune } from './published-communes.js'

const now = Date.parse('2026-01-01T12:00:00Z')
const commune: PublishedCommune = {
  codeCommune: '2A999',
  nomCommune: 'Commune fictive',
  idRevision: 'published-fictional',
  dateRevision: null,
  nbNumeros: 3,
  nbNumerosCertifies: 2,
  nbVoies: 1,
  nbLieuxDits: 0,
}
const fixture = () => ({
  history: { errors: vi.fn().mockResolvedValue([]), warnings: vi.fn().mockResolvedValue([]) },
  published: vi.fn().mockResolvedValue([commune]),
  current: vi
    .fn()
    .mockResolvedValue(new Map([['2A999', { id: 'published-fictional', publishedAt: null }]])),
  revisionStatuses: vi.fn().mockResolvedValue(new Map()),
  now: () => now,
})
it('preserves filtering, order, duplicates and the priority of POST cogs over communes', () => {
  expect(requestedCogs('2B999, invalid, 2A999, 2A999')).toEqual(['2B999', '2A999', '2A999'])
  expect(requestedCogs(null, { cogs: ['2A999', null, '2B999'] })).toEqual(['2A999', '2B999'])
  expect(requestedCogs(null, { communes: [{ cog: '2B999' }, null, { cog: 1000 }] })).toEqual([
    '2B999',
  ])
  expect(() => requestedCogs(null, { cogs: [], communes: [{ cog: '2A999' }] })).toThrow(
    'Body invalide',
  )
})
it('limits valid entries before deduplication and rejects empty/invalid input', () => {
  expect(requestedCogs(Array(1000).fill('2A999').join(','))).toHaveLength(1000)
  expect(() => requestedCogs(Array(1001).fill('2A999').join(','))).toThrow('Maximum 1000')
  for (const value of [undefined, [], ' ', '96001']) expect(() => requestedCogs(value)).toThrow()
  expect(() => requestedCogs(null, null)).toThrow('Body invalide')
})
it.each([
  [null, undefined, undefined, 'warning', 'Aucune révision'],
  [null, { id: 'new', publishedAt: '2026-01-01T11:30:00Z' }, undefined, 'warning', 'En cours'],
  ['old', { id: 'new', publishedAt: '2026-01-01T11:00:00Z' }, undefined, 'error', 'Erreur'],
  ['old', { id: 'new', publishedAt: null }, undefined, 'error', 'Erreur'],
  ['same', { id: 'same', publishedAt: null }, 'error', 'error', 'Erreur'],
  ['same', { id: 'same', publishedAt: null }, 'warning', 'warning', 'Avertissement'],
  ['same', { id: 'same', publishedAt: null }, undefined, 'success', 'Valide'],
] as const)(
  'computes historical state from publication and current revision',
  (published, current, alert, status, label) => {
    expect(computeCommuneStatus(published, current, alert, now)).toEqual({ status, label })
  },
)
it('never considers two unusable revision identifiers valid', () => {
  expect(() => computeCommuneStatus(null, { id: '', publishedAt: null }, undefined, now)).toThrow(
    'unavailable',
  )
})
it('returns actual published statistics and keeps response order and duplicates', async () => {
  const options = fixture()
  const rows = await createCommuneStatusService(options)(['2A999', '2B999', '2A999'])
  expect(rows.map((row) => row.cog)).toEqual(['2A999', '2B999', '2A999'])
  expect(rows[0]).toEqual({
    cog: '2A999',
    nomCommune: commune.nomCommune,
    idRevision: commune.idRevision,
    dateRevision: null,
    nbNumeros: 3,
    nbNumerosCertifies: 2,
    nbVoies: 1,
    nbLieuxDits: 0,

    status: 'success',
    label: 'Valide',
    tauxCertifies: 67,
  })
  expect(rows[1]).toEqual({ cog: '2B999', status: 'warning', label: 'Aucune révision' })
  expect(options.history.errors).toHaveBeenCalledWith(500)
  expect(options.history.warnings).toHaveBeenCalledWith(1000)
})
it('prioritizes local errors over warnings and does not require the depot if all communes are flagged', async () => {
  const options = fixture()
  options.history.errors.mockResolvedValue([{ cog: '2A999' }])
  options.history.warnings.mockResolvedValue([{ cog: '2A999' }, { cog: '2B999' }])
  expect(
    (await createCommuneStatusService(options)(['2A999', '2B999'])).map((row) => row.label),
  ).toEqual(['Erreur', 'Avertissement'])
  expect(options.current).not.toHaveBeenCalled()
})
it('does not confuse a success event with an unpublished revision or fabricate zero statistics', async () => {
  const options = fixture()
  options.published.mockResolvedValue([])
  options.current.mockResolvedValue(new Map([['2A999', { id: 'new', publishedAt: null }]]))
  options.revisionStatuses.mockResolvedValue(new Map([['2A999:new', 'success']]))
  expect(await createCommuneStatusService(options)(['2A999'])).toEqual([
    { cog: '2A999', status: 'error', label: 'Erreur' },
  ])
  expect(options.revisionStatuses).toHaveBeenCalledWith([])
})
it('propagates dependency failures instead of returning partial or empty success', async () => {
  const options = fixture()
  options.current.mockRejectedValue(new Error('depot unavailable'))
  await expect(createCommuneStatusService(options)(['2A999'])).rejects.toThrow('unavailable')
})
it('uses null certification ratio for a genuinely empty published commune', async () => {
  const options = fixture()
  options.published.mockResolvedValue([{ ...commune, nbNumeros: 0, nbNumerosCertifies: 0 }])
  expect((await createCommuneStatusService(options)(['2A999']))[0].tauxCertifies).toBeNull()
})
it('parameterizes revision lookups and skips SQL for no matching publication', async () => {
  const query = vi.fn().mockResolvedValue({
    rows: [{ cog: '2A999', revisionId: 'published-fictional', status: 'warning' }],
  })
  const read = createRevisionStatusReader({ query })
  expect((await read([])).size).toBe(0)
  expect(query).not.toHaveBeenCalled()
  expect(
    (await read([{ cog: '2A999', revisionId: 'published-fictional' }])).get(
      '2A999:published-fictional',
    ),
  ).toBe('warning')
  expect(query.mock.calls[0][0]).toContain('DISTINCT ON')
  expect(query.mock.calls[0][0]).toContain('"createdAt" DESC,id DESC')
  expect(query.mock.calls[0][0]).not.toContain('published-fictional')
  expect(query.mock.calls[0][1]).toEqual([['2A999'], ['published-fictional']])
})

it('ignores malformed POST entries without coercing objects or arrays', () => {
  expect(
    requestedCogs(null, { cogs: ['2A999', { toString: null }, ['2B999'], 12345, true] }),
  ).toEqual(['2A999', '12345'])
  expect(() => requestedCogs(null, { cogs: [{ toString: null }, ['2B999']] })).toThrow(
    'Body invalide',
  )
})
