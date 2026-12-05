/** Cross-package contract: the real writer projection must survive persistence validation. */
import { expect, it } from 'vitest'

import { getBanObjectsFromBalRows } from '../../apps/ban-core-writer/src/helper.js'
import { enrichMessage, prepareMessage } from '../../apps/target-key/src/keys.js'
import { banPgAddressSchema } from '../../packages/api/src/recovery/address.model.js'
import { banPgCommonToponymSchema } from '../../packages/api/src/recovery/commonToponym.model.js'
import { banPgDistrictSchema } from '../../packages/api/src/recovery/district.model.js'

it('preserves key metadata through the actual writer and persistence schemas', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const objects = getBanObjectsFromBalRows(
    [
      {
        id_ban_commune: id,
        id_ban_toponyme: id,
        id_ban_adresse: id,
        commune_insee: '96001',
        commune_nom: 'Commune fictive',
        voie_nom: 'Voie fictive',
        numero: 12,
        position: 'entrée',
        long: 0,
        lat: 0,
        cle_interop: '96002_a001_00012',
        ban_enrich_retained_cle_interop: '96002_a001_00012',
        ban_enrich_ban_target_keys_address: ['96001~VOIE-FICTIVE~12'],
        ban_enrich_ban_target_keys_toponym: ['96001~VOIE-FICTIVE'],
        ban_enrich_ban_target_keys_district: ['96001'],
      },
    ],
    'fra',
  )
  const address = banPgAddressSchema.parse(objects.addresses[id])
  expect(address.meta.interop).toEqual({ balProvidedKey: '96002_a001_00012' })
  expect(address.meta.interopSelection).toEqual({ retainedKey: '96002_a001_00012' })
  expect(address.meta.ban?.targetKeys).toEqual(['96001~VOIE-FICTIVE~12'])
  expect(banPgCommonToponymSchema.parse(objects.commonToponyms[id]).meta.ban?.targetKeys).toEqual([
    '96001~VOIE-FICTIVE',
  ])
  expect(banPgDistrictSchema.parse(objects.districts[id]).meta.ban?.targetKeys).toEqual(['96001'])
})

it('keeps target-key legacy IDs through writer grouping and actual persistence validators', () => {
  const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
  const row = {
    __balRowIndex: 0,
    id_ban_commune: ids[0],
    id_ban_toponyme: ids[1],
    id_ban_adresse: ids[2],
    commune_insee: '96001',
    commune_nom: 'Commune fictive',
    voie_nom: 'Voie fictive',
    numero: 12,
    position: 'entrée',
    long: 0,
    lat: 0,
    cle_interop: '96001_a001_00012',
  }
  const prepared = prepareMessage({
    id: 'legacy-writer-fixture',
    rows: [
      row,
      { ...row, __balRowIndex: 1, long: 1 },
      { ...row, __balRowIndex: 2, id_ban_adresse: ids[3] },
    ],
  })
  const enriched = enrichMessage(prepared, {})
  const objects = getBanObjectsFromBalRows(enriched.rows, 'fra')
  const first = banPgAddressSchema.parse(objects.addresses[ids[2]])
  const second = banPgAddressSchema.parse(objects.addresses[ids[3]])
  expect(first.positions).toHaveLength(2)
  expect(first.meta.ban?.legacyDeprecatedId).toBe('96001_a001_00012')
  expect(second.meta.ban?.legacyDeprecatedId).not.toBe(first.meta.ban?.legacyDeprecatedId)
  expect(second.meta.interop?.balProvidedKey).toBe('96001_a001_00012')
  expect(second.id).toBe(ids[3])
  expect(
    banPgCommonToponymSchema.parse(objects.commonToponyms[ids[1]]).meta.ban?.legacyDeprecatedId,
  ).toBe('96001_a001')
  expect(banPgDistrictSchema.parse(objects.districts[ids[0]]).meta.ban?.legacyDeprecatedId).toBe(
    '96001',
  )
})
