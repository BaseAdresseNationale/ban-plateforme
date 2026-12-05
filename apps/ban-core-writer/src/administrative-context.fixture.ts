import type { AdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'

export const administrativeFixture: AdministrativeContextUpdate = {
  districtId: '11111111-1111-4111-8111-111111111101',
  sourceCog: '96001',
  contentHash: 'a'.repeat(64),
  revision: 1,
  context: { code: '96001', name: 'COMMUNE FICTIVE', type: 'commune-actuelle', population: 0 },
  reference: {
    name: '@etalab/decoupage-administratif',
    version: '6.0.0',
    millesime: '2026',
    files: {
      communes: { url: 'https://example.invalid/communes.json', sha256: 'b'.repeat(64) },
      departements: { url: 'https://example.invalid/departements.json', sha256: 'c'.repeat(64) },
      regions: { url: 'https://example.invalid/regions.json', sha256: 'd'.repeat(64) },
    },
  },
}
