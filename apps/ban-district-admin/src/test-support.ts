import { createReference, currentReference } from './reference.js'

export const districtId = '11111111-1111-4111-8111-111111111101'
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
const reference = createReference(currentReference, {
  communes: bytes([
    {
      code: '96001',
      nom: 'COMMUNE FICTIVE',
      type: 'commune-actuelle',
      departement: '96',
      region: '99',
      population: 0,
      codesPostaux: [],
    },
  ]),
  departements: bytes([{ code: '96', nom: 'DEPARTEMENT FICTIF' }]),
  regions: bytes([{ code: '99', nom: 'REGION FICTIVE' }]),
})
const resolved = reference.resolve('96001')
if (resolved.status !== 'found') throw new Error('Expected synthetic context')
export const administrativeUpdate = {
  districtId,
  sourceCog: '96001',
  reference: reference.reference,
  context: resolved.context,
  contentHash: resolved.contentHash,
  revision: 1,
}
export const administrativeState = {
  cog: '96001',
  active: true,
  stored: administrativeUpdate,
}
export const administrativeBal = {
  id: 'synthetic-bal',
  meta: { filename: 'synthetic.csv', retained: true },
  rows: [0, 1].map((index) => ({
    __balRowIndex: index,
    id_ban_commune: districtId,
    commune_insee: '96001',
    id_ban_adresse: '11111111-1111-4111-8111-111111111102',
    long: 1,
    lat: 45,
  })),
}
