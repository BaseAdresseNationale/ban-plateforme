import type { ExportRequestConfigs } from '../types.js'

export const diffRequestConfigs = {
  district: {
    dataName: 'diff_district_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS diff_district_ndjson
      FROM ban.diff_district_ndjson(
        $1::timestamptz,    -- from
        $2::timestamptz,    -- to
        $3::uuid[],         -- ids
        $4::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.district current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{datas,0,id}')::uuid
    `,
    params: ['from', 'to', 'district_ids', 'departements'],
  },
  toponym: {
    dataName: 'diff_common_toponym_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS diff_common_toponym_ndjson
      FROM ban.diff_common_toponym_ndjson(
        $1::timestamptz,    -- from
        $2::timestamptz,    -- to
        $3::uuid[],         -- ids
        $4::uuid[],         -- district_ids
        $5::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.common_toponym current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{datas,0,id}')::uuid
    `,
    params: ['from', 'to', 'common_toponym_ids', 'district_ids', 'departements'],
  },
  address: {
    dataName: 'diff_address_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS diff_address_ndjson
      FROM ban.diff_address_ndjson(
        $1::timestamptz,    -- from
        $2::timestamptz,    -- to
        $3::uuid[],         -- ids
        $4::uuid[],         -- common_toponym_ids
        $5::uuid[],         -- district_ids
        $6::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.address current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{datas,0,id}')::uuid
    `,
    params: ['from', 'to', 'address_ids', 'common_toponym_ids', 'district_ids', 'departements'],
  },
} satisfies ExportRequestConfigs
