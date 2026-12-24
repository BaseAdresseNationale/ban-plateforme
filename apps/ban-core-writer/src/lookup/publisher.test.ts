import { describe, expect, it } from 'vitest'

import type { LookupManifest } from '@ban/shared-lib'

import type { ReadyBal } from './contracts.js'
import { InvalidLookupInput, PublicationBusy } from './contracts.js'
import type { PreparedLookup } from './documents.js'
import type { LookupRequest, LookupStore, LookupVersion } from './publisher.js'
import { compareRank, createLookupPublisher } from './publisher.js'
import { fixtureAdmin, fixtureBal, fixtureRow } from './test-support/fixture.js'

const present = <T>(value: T | null | undefined): T => {
  if (value === undefined || value === null) throw new Error('Expected fixture value')
  return value
}
const fixture = () => {
  let generation = 0,
    active: LookupManifest | null = null
  const requests = new Map<string, LookupRequest>(),
    versions = new Map<string, LookupVersion>(),
    sources = new Map<string, ReadyBal>(),
    docs = new Map<string, PreparedLookup[]>()
  let context = fixtureAdmin
  let writeFailure = false
  let onPublish: (() => Promise<void>) | undefined
  const global = new Map<string, string>()
  const store: LookupStore = {
    async withdrawn() {
      return new Set()
    },
    async staleDistricts() {
      return []
    },
    async reserveMessage(id, digest) {
      const previous = global.get(id)
      if (previous && previous !== digest) throw new InvalidLookupInput()
      global.set(id, digest)
    },
    async reserve(districtId, balId, inputHash) {
      const key = `${districtId}:${balId}`
      const previous = requests.get(key)
      if (previous) {
        if (previous.inputHash !== inputHash) throw new InvalidLookupInput()
        return previous
      }
      const request = {
        _id: balId,
        balId,
        districtId,
        inputHash,
        generation: ++generation,
        sourceId: balId,
      }
      requests.set(key, request)
      return request
    },
    async manifest() {
      return active
    },
    async context() {
      return context
    },
    async saveSource(request, bal) {
      sources.set(request.sourceId, bal)
    },
    async loadSource(sourceId) {
      const bal = sources.get(sourceId)
      if (!bal) throw new PublicationBusy()
      return bal
    },
    async claim(version) {
      const old = versions.get(version._id)
      if (old && old.status !== 'failed') return old
      const next = { ...version, createdAt: old?.createdAt ?? version.createdAt }
      versions.set(next._id, next)
      return next
    },
    async write(version, prepared) {
      if (writeFailure) throw new Error('synthetic write failure')
      docs.set(version._id, prepared)
    },
    async prepared(version, _owner, count) {
      version.status = 'prepared'
      version.documentCount = count
    },
    async publish(version, expectedVersion) {
      if (onPublish) {
        const fn = onPublish
        onPublish = undefined
        await fn()
      }
      if (expectedVersion && active?.versionId !== expectedVersion) return 'changed'
      if (active?.versionId === version._id) return 'duplicate'
      if (active && compareRank(active, version) >= 0) return 'superseded'
      active = {
        _id: version.districtId,
        schemaVersion: 1,
        versionId: version._id,
        sourceId: version.sourceId,
        generation: version.generation,
        administrativeRevision: version.administrativeRevision,
        publishedAt: new Date(),
        documentCount: present(version.documentCount),
      }
      return 'published'
    },
    async finish(key, status) {
      const version = versions.get(key._id)
      if (version) version.status = status
    },
    async fail(version) {
      if (version.status === 'preparing') version.status = 'failed'
    },
    async cleanup() {
      return 0
    },
  }
  return {
    store,
    requests,
    versions,
    docs,
    publisher: createLookupPublisher(store),
    current: () => active,
    setContext: (next: typeof fixtureAdmin) => {
      context = next
    },
    failWrite: (value: boolean) => {
      writeFailure = value
    },
    beforePublish: (callback: () => Promise<void>) => {
      onPublish = callback
    },
  }
}
describe('lookup publication state machine', () => {
  it('replays and refreshes a compact source without dropping any position', async () => {
    const test = fixture()
    const first = fixtureRow({ ban_enrich_administrative_context: undefined })
    const bal = fixtureBal([first, fixtureRow({ __balRowIndex: 1, long: 3.1 })])
    expect(await test.publisher.publishBal(bal)).toBe('published')
    const previous = present(test.current())
    expect(await test.publisher.publishBal(bal)).toBe('duplicate')
    expect(await test.store.loadSource(previous.sourceId)).toEqual(bal)
    const next = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    expect(await test.publisher.refreshContext(next)).toBe('published')
    const current = present(test.current())
    expect(current.generation).toBe(previous.generation)
    expect(current.administrativeRevision).toBe(2)
    for (const { versionId } of [previous, current]) {
      const address = test.docs.get(versionId)?.find((doc) => doc.kind === 'address')
      expect(address?.payload.positions).toHaveLength(2)
    }
  })

  it.each([
    [undefined, undefined],
    [fixtureAdmin, null],
    [fixtureAdmin, { ...fixtureAdmin, revision: 2 }],
    [undefined, { ...fixtureAdmin, districtId: '00000000-0000-4000-8000-000000000099' }],
  ])(
    'rejects missing, invalid, conflicting or foreign contexts before publication %#',
    async (a, b) => {
      const test = fixture()
      const bal = fixtureBal([
        fixtureRow({ ban_enrich_administrative_context: a }),
        fixtureRow({ __balRowIndex: 1, ban_enrich_administrative_context: b }),
      ])
      await expect(test.publisher.publishBal(bal)).rejects.toBeInstanceOf(InvalidLookupInput)
      expect(test.current()).toBeNull()
      expect(test.docs.size).toBe(0)
    },
  )

  it('reserves one request generation, replays without another generation and rejects changed payload', async () => {
    const test = fixture(),
      bal = fixtureBal()
    expect(await test.publisher.publishBal(bal)).toBe('published')
    const current = test.current()
    expect(await test.publisher.publishBal(bal)).toBe('duplicate')
    expect(test.current()).toBe(current)
    expect(test.requests.size).toBe(1)
    await expect(
      test.publisher.publishBal(fixtureBal([fixtureRow({ numero: 13 })])),
    ).rejects.toBeInstanceOf(InvalidLookupInput)
    expect(test.current()).toBe(current)
  })
  it('keeps the previous complete version after preparation fails and resumes the same generation', async () => {
    const test = fixture()
    await test.publisher.publishBal(fixtureBal())
    const previous = test.current()
    test.failWrite(true)
    const next = fixtureBal([fixtureRow({ voie_nom: 'Nouvelle voie fictive' })], 'synthetic-next')
    await expect(test.publisher.publishBal(next)).rejects.toThrow('synthetic write failure')
    expect(test.current()).toBe(previous)
    const reserved = present(
      [...test.requests.values()].find((request) => request.balId === next.id),
    ).generation
    test.failWrite(false)
    expect(await test.publisher.publishBal(next)).toBe('published')
    expect(present(test.current()).generation).toBe(reserved)
  })
  it('never promotes an old BAL when it is retried after a newer publication', async () => {
    const test = fixture(),
      old = fixtureBal(),
      next = fixtureBal([fixtureRow({ numero: 13 })], 'newer')
    await test.publisher.publishBal(old)
    await test.publisher.publishBal(next)
    const latest = test.current()
    expect(await test.publisher.publishBal(old)).toBe('superseded')
    expect(test.current()).toBe(latest)
    expect(test.requests.size).toBe(2)
  })
  it('never restores a transferred object through an administrative revision', () => {
    const before = { generation: 1, administrativeRevision: 2 }
    const withdrawn = { ...before, withdrawnCount: 1 }
    expect(compareRank(withdrawn, { ...before, administrativeRevision: 3 })).toBeGreaterThan(0)
    expect(compareRank({ ...before, generation: 2 }, withdrawn)).toBeGreaterThan(0)
  })
  it('catches up if a context update precedes the very first pointer switch', async () => {
    const test = fixture()
    const updated = { ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) }
    test.beforePublish(async () => {
      test.setContext(updated)
      expect(await test.publisher.refreshContext(updated)).toBe('duplicate')
    })
    expect(await test.publisher.publishBal(fixtureBal())).toBe('published')
    expect(test.current()).toMatchObject({ generation: 1, administrativeRevision: 2 })
    expect(test.requests.size).toBe(1)
  })
  it('refreshes current administrative values without changing its BAL generation', async () => {
    const test = fixture()
    await test.publisher.publishBal(fixtureBal())
    const generation = present(test.current()).generation
    test.setContext({
      ...fixtureAdmin,
      revision: 2,
      contentHash: 'b'.repeat(64),
      context: {
        ...fixtureAdmin.context,
        name: 'Nom administratif actualisé',
        population: 84,
        type: 'commune nouvelle',
      },
    })
    expect(await test.publisher.refreshContext(fixtureAdmin)).toBe('published')
    expect(test.current()).toMatchObject({ generation, administrativeRevision: 2 })
    const docs = present(test.docs.get(present(test.current()).versionId))
    expect(present(docs.find((doc) => doc.kind === 'address')).payload.commune).toMatchObject({
      nom: 'Nom administratif actualisé',
    })
    expect(present(docs.find((doc) => doc.kind === 'district')).payload).toMatchObject({
      population: 84,
      typeCommune: 'commune nouvelle',
    })
    expect(await test.publisher.refreshContext(fixtureAdmin)).toBe('duplicate')
  })
  it('restarts an administrative refresh from the new BAL if it changes before the pointer switch', async () => {
    const test = fixture()
    await test.publisher.publishBal(fixtureBal())
    test.setContext({ ...fixtureAdmin, revision: 2, contentHash: 'b'.repeat(64) })
    test.beforePublish(async () => {
      await test.publisher.publishBal(
        fixtureBal([fixtureRow({ numero: 13 })], 'newer-during-refresh'),
      )
    })
    await test.publisher.refreshContext(fixtureAdmin)
    expect(test.current()).toMatchObject({ generation: 2, administrativeRevision: 2 })
    expect(
      present(
        present(test.docs.get(present(test.current()).versionId)).find(
          (doc) => doc.kind === 'address',
        ),
      ).payload.numero,
    ).toBe(13)
  })
  it('uses the newer refresh argument even while the projection cache still has the active context', async () => {
    const test = fixture()
    await test.publisher.publishBal(fixtureBal())
    const generation = present(test.current()).generation
    const updated = {
      ...fixtureAdmin,
      revision: 2,
      contentHash: 'b'.repeat(64),
      context: { ...fixtureAdmin.context, population: 43 },
    }
    expect(await test.publisher.refreshContext(updated)).toBe('published')
    expect(test.current()).toMatchObject({ generation, administrativeRevision: 2 })
  })
  it('refuses incomplete enrichment before reserving any new visible generation', async () => {
    const test = fixture(),
      bal = fixtureBal()
    bal.enrichment.completed = bal.enrichment.completed.slice(1)
    await expect(test.publisher.publishBal(bal)).rejects.toThrow()
    expect(test.requests.size).toBe(0)
    expect(test.current()).toBeNull()
  })
})
