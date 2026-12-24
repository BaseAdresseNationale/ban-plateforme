/** Human recipe on owned disposable resources. No existing endpoint or environment file is used. */
import { createPipelineFixture, fixtureIds, waitFor } from '../test/support/pipeline-fixture.mjs'

let requested = false
let finish: () => void = () => {}
const signal = () => {
  requested = true
  finish()
}
process.on('SIGINT', signal)
process.on('SIGTERM', signal)
let fixture: Awaited<ReturnType<typeof createPipelineFixture>> | undefined
try {
  fixture = await createPipelineFixture()
  await fixture.submit()
  const active = fixture
  await waitFor(async () => (await active.get('96001')).status === 200)
  console.log(
    'Recette prête : API et trois conteneurs dédiés ; beauty/old-district = contributions fictives déclarées.',
  )
  console.log(`LOOKUP_REVIEW_URL=${fixture.base}`)
  for (const id of ['96001', '96001_a001', '96001_a001_00012', fixtureIds[4]])
    console.log(`curl --include '${fixture.base}/api/lookup/v1/${encodeURIComponent(id)}'`)
  console.log(
    'Attendus : commune(population42,2numéros),voie,numero(2positions),lieu-dit. Ctrl+C pour nettoyer ces seules ressources.',
  )
  if (!requested)
    await new Promise<void>((done) => {
      finish = done
    })
} catch {
  console.error('Échec de la recette lookup fictive ; aucune destination métier utilisée.')
  process.exitCode = 1
} finally {
  await fixture?.stop()
  process.removeListener('SIGINT', signal)
  process.removeListener('SIGTERM', signal)
}
