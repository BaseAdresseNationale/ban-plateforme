/** Explicit integration of real postal, administrative and target-key consumers, durable workflow/publication and usual HTTP API.
 * The five enrichers use synthetic references, including a temporary SQLite Gazetteer.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import {
  type createPipelineFixture,
  fixtureCsv,
  fixtureIds,
  secondaryIds,
  startTestPipeline,
  waitFor,
} from './support/pipeline-fixture.mjs'

const enabled = process.env.RUN_LOOKUP_PIPELINE_TESTS === '1'
let pipeline: ReturnType<typeof startTestPipeline> | undefined
let fixture: Awaited<ReturnType<typeof createPipelineFixture>> | undefined
let initialId = '',
  initialVersion = ''
const requireFixture = () => {
  assert.ok(fixture)
  return fixture
}

describe('real enrichment to coherent Mongo lookup HTTP', { skip: !enabled }, () => {
  before(
    async () => {
      pipeline = startTestPipeline()
      fixture = await pipeline.ready
      initialId = await fixture.submit()
      await waitFor(async () => (await requireFixture().get('96001')).status === 200)
      initialVersion = String((await fixture.manifest())?.versionId)
    },
    { timeout: 180_000 },
  )
  after(
    async () => {
      await pipeline?.stop()
    },
    { timeout: 30000 },
  )

  it('combines real postal/admin/target-key results, positions and legacy collisions through the usual API', async () => {
    const test = requireFixture()
    const commune = await test.get('96001')
    assert.equal(commune.status, 200)
    assert.equal(commune.body.type, 'commune')
    assert.equal(commune.body.population, 42)
    assert.equal(commune.body.nbNumeros, 2)
    assert.equal(commune.body.nbVoies, 1)
    assert.equal(commune.body.nbLieuxDits, 1)
    assert.deepEqual((await test.get(fixtureIds[0])).body, commune.body)
    const first = await test.get(fixtureIds[2]),
      second = await test.get(fixtureIds[3])
    assert.equal(first.status, 200)
    assert.deepEqual((await test.get(fixtureIds[2].toUpperCase())).body, first.body)
    assert.equal(second.status, 200)
    assert.equal(first.body.type, 'numero')
    assert.equal((first.body.positions as unknown[]).length, 2)
    assert.equal(first.body.codePostal, '96001')
    assert.equal(first.body.libelleAcheminement, 'COMMUNE FICTIVE')
    assert.notEqual(first.body.id, second.body.id)
    assert.equal(first.body.cleInterop, '96001_a001_00012')
    assert.equal(second.body.cleInterop, '96001_a001_00012')
    assert.deepEqual((await test.get(String(second.body.id))).body, second.body)
    const voie = await test.get(fixtureIds[1]),
      lieuDit = await test.get(fixtureIds[4])
    assert.equal(voie.body.type, 'voie')
    assert.equal((voie.body.numeros as unknown[]).length, 2)
    assert.equal(lieuDit.body.type, 'lieu-dit')
    assert.match(String(lieuDit.body.id), /^96001_[a-z0-9]{6}$/)
    assert.deepEqual(lieuDit.body.numeros, [])
    assert.deepEqual(
      new Set(test.observed.filter((item) => item.id === initialId).map((item) => item.service)),
      new Set(['postal-code', 'ban-district-admin', 'target-key', 'beautifier', 'old-district']),
    )
    await waitFor(() => test.accepted.some((item) => item.id === initialId))
    assert.equal(test.failures.length, 0)
    assert.equal(await test.apiSqlConnections(), 0)
  })

  it('replays the original parsed BAL without a new target-key identity or Mongo version', async () => {
    const test = requireFixture()
    await test.replay(initialId)
    const contributions = (service: string) =>
      test.observed.filter((item) => item.id === initialId && item.service === service)
    const services = [
      'postal-code',
      'ban-district-admin',
      'target-key',
      'beautifier',
      'old-district',
    ]
    await waitFor(() => services.every((service) => contributions(service).length >= 2))
    await test.waitForMerger()
    const [first, replayed] = contributions('target-key')
    assert.ok(first.identities)
    assert.ok(first.identities.some((row) => row.ban_enrich_legacy_deprecated_id_address))
    assert.ok(
      first.identities.some((row) => {
        const keys = row.ban_enrich_ban_target_keys_address
        return Array.isArray(keys) && keys.length > 0
      }),
    )
    assert.deepEqual(replayed.identities, first.identities)
    assert.equal(test.ready.length, 1)
    assert.equal(test.accepted.filter((item) => item.id === initialId).length, 1)
    assert.equal(String((await test.manifest())?.versionId), initialVersion)
    assert.equal(test.failures.length, 0)
    assert.equal((await test.get(fixtureIds[2])).body.libelleAcheminement, 'COMMUNE FICTIVE')
  })

  it('round-trips an actual generated deprecated legacy identifier containing a C1 suffix', async () => {
    const test = requireFixture()
    const id = '00000000-0000-4000-8000-000000096006'
    const csv =
      fixtureCsv +
      `${fixtureIds[0]};${fixtureIds[1]};${id};96001;Commune fictive;Voie fictive;14;\u0085;2.03;46.03;entrée;2026-01-02;1;96001_x001_00014;960010000AA0003\n`
    await test.submit(csv)
    await waitFor(async () => (await test.get(id)).status === 200)
    const response = await test.get(id)
    assert.ok(String(response.body.id).endsWith('_\u0085'))
    assert.deepEqual((await test.get(String(response.body.id))).body, response.body)
    assert.equal((await test.get('96001')).body.nbNumeros, 3)
    initialVersion = String((await test.manifest())?.versionId)
  })

  it('keeps the previous complete version visible during postal failure, then publishes a repaired replay', async () => {
    const test = requireFixture()
    await test.postalReference(null)
    const id = await test.submit(fixtureCsv.replaceAll('Voie fictive', 'Voie fictive révisée'))
    await waitFor(() =>
      test.failures.some((item) => item.stage === 'postal' && item.original?.id === id),
    )
    const previous = await test.get(fixtureIds[2])
    assert.equal((previous.body.voie as Record<string, unknown>).nomVoie, 'Voie fictive')
    assert.equal(previous.body.libelleAcheminement, 'COMMUNE FICTIVE')
    assert.equal(String((await test.manifest())?.versionId), initialVersion)
    assert.equal(
      test.ready.some((item) => item && typeof item === 'object' && 'id' in item && item.id === id),
      false,
    )
    await test.postalReference('COMMUNE FICTIVE RÉVISÉE')
    const samples: Record<string, unknown>[] = [previous.body]
    await test.replay(id)
    await waitFor(async () => {
      const current = await test.get(fixtureIds[2])
      assert.equal(current.status, 200)
      samples.push(current.body)
      return (current.body.voie as Record<string, unknown>).nomVoie === 'Voie fictive révisée'
    })
    for (const sample of samples) {
      const name = (sample.voie as Record<string, unknown>).nomVoie
      assert.ok(name === 'Voie fictive' || name === 'Voie fictive révisée')
      assert.equal(
        sample.libelleAcheminement,
        name === 'Voie fictive' ? 'COMMUNE FICTIVE' : 'COMMUNE FICTIVE RÉVISÉE',
      )
    }
    assert.notEqual(String((await test.manifest())?.versionId), initialVersion)
  })

  it('propagates a real administrative context revision through its outbox to a new Mongo/HTTP version', async () => {
    const test = requireFixture()
    const previous = await test.manifest()
    await test.refresh(84)
    await waitFor(async () => (await test.get('96001')).body.population === 84)
    const current = await test.manifest()
    assert.equal(current?.generation, previous?.generation)
    assert.ok(Number(current?.administrativeRevision) > Number(previous?.administrativeRevision))
    assert.notEqual(current?.versionId, previous?.versionId)
    const address = await test.get(fixtureIds[2])
    assert.equal((address.body.voie as Record<string, unknown>).nomVoie, 'Voie fictive révisée')
    assert.equal(address.body.libelleAcheminement, 'COMMUNE FICTIVE RÉVISÉE')
  })
  it('handles a multi-commune BAL with a required enrichment failure and an explicit whole-BAL replay', async () => {
    const test = requireFixture()
    const previous = await test.manifest()
    const csv =
      fixtureCsv.replaceAll('Voie fictive', 'Voie multicommunale fictive') +
      `${secondaryIds[0]};${secondaryIds[1]};${secondaryIds[2]};96002;Commune fictive deux;Voie fictive deux;1;;2.05;46.05;entrée;2026-01-02;1;96002_a001_00001;960020000AA0001\n`
    await test.postalReference(null, '96002')
    const id = await test.submit(csv)
    await waitFor(() =>
      test.failures.some((item) => item.stage === 'postal' && item.original?.id === id),
    )
    assert.equal((await test.get('96002')).status, 404)
    assert.equal((await test.manifest())?.versionId, previous?.versionId)
    await test.postalReference('COMMUNE FICTIVE DEUX', '96002')
    await test.replay(id)
    await waitFor(
      async () =>
        (await test.get('96002')).status === 200 &&
        ((await test.get(fixtureIds[2])).body.voie as Record<string, unknown>).nomVoie ===
          'Voie multicommunale fictive',
    )
    assert.equal((await test.get('96001')).body.nbNumeros, 2)
    assert.equal((await test.get('96002')).body.nbNumeros, 1)
    const second = await test.get(secondaryIds[2])
    assert.equal(second.status, 200)
    assert.equal((second.body.commune as Record<string, unknown>).code, '96002')
    assert.equal(second.body.libelleAcheminement, 'COMMUNE FICTIVE DEUX')
    assert.notEqual((await test.manifest(secondaryIds[0]))?.versionId, undefined)
  })
})
