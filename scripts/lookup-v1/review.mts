/** Human review: synthetic fixtures and a newly created local Mongo only. */

import {
  createMongoLookupStore,
  lookupStorageCollections,
} from '../../apps/ban-core-writer/src/lookup/mongo-store.js'
import { createLookupPublisher } from '../../apps/ban-core-writer/src/lookup/publisher.js'
import {
  fixtureAdmin,
  fixtureBal,
  fixtureIds,
} from '../../apps/ban-core-writer/src/lookup/test-support/fixture.js'
import { createLookupTestResources } from '../../apps/ban-core-writer/src/lookup/test-support/test-resources.js'

const resources = createLookupTestResources()
try {
  const client = await resources.mongo(),
    db = client.db(`lookup_review_${resources.token}`)
  const store = createMongoLookupStore(db)
  await store.initialize()
  const publisher = createLookupPublisher(store)
  const bal = fixtureBal()
  await publisher.publishBal(bal)
  const first = await store.manifest(fixtureIds[0])
  console.log('Version initiale publiée :', first?.documentCount, 'documents')
  const documents = await db
    .collection(lookupStorageCollections.documents)
    .find({ versionId: first?.versionId })
    .toArray()
  console.table(
    documents.map(({ kind, payload }) => ({ kind, id: payload.id, type: payload.type })),
  )
  await publisher.publishBal(bal)
  console.log(
    'Rejeu sans nouvelle génération :',
    (await store.manifest(fixtureIds[0]))?.generation === first?.generation,
  )
  const changed = structuredClone(bal)
  changed.meta.idRevision = 'contenu-different-interdit'
  try {
    await publisher.publishBal(changed)
    throw new Error('Le refus attendu ne s’est pas produit')
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'InvalidLookupInput') throw error
    console.log('Même identifiant avec autre contenu : refus explicite')
  }
  console.log(
    'Version initiale conservée après refus :',
    (await store.manifest(fixtureIds[0]))?.versionId === first?.versionId,
  )
  const updated = {
    ...fixtureAdmin,
    revision: 2,
    contentHash: 'b'.repeat(64),
    context: { ...fixtureAdmin.context, population: 43 },
  }
  await db
    .collection('administrativeContexts')
    .replaceOne({ _id: fixtureIds[0] }, { _id: fixtureIds[0], ...updated }, { upsert: true })
  await publisher.refreshContext(updated)
  const current = await store.manifest(fixtureIds[0])
  console.log('Révision administrative après actualisation :', current?.administrativeRevision)
  const commune = await db
    .collection(lookupStorageCollections.documents)
    .findOne({ versionId: current?.versionId, kind: 'district' })
  console.log('Population actualisée :', commune?.payload.population)
  console.log('Journal des seules ressources créées :', resources.journal)
} finally {
  await resources.cleanup()
  console.log('Conteneur dédié supprimé ; aucun volume persistant créé.')
}
