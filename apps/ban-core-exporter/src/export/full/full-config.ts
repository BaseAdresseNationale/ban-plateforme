import type { ExportRequestConfigs } from '../types.js'

export const fullRequestConfigs = {
  district: {
    dataName: 'snapshot_district_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS snapshot_district_ndjson
      FROM ban.snapshot_district_ndjson(
        $1::timestamptz,    -- at
        $2::uuid[],         -- ids
        $3::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.district current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{data,id}')::uuid
    `,
    params: ['at', 'district_ids', 'departements'],
  },
  toponym: {
    dataName: 'snapshot_common_toponym_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS snapshot_common_toponym_ndjson
      FROM ban.snapshot_common_toponym_ndjson(
        $1::timestamptz,    -- at
        $2::uuid[],         -- ids
        $3::uuid[],         -- district_ids
        $4::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.common_toponym current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{data,id}')::uuid
    `,
    params: ['at', 'common_toponym_ids', 'district_ids', 'departements'],
  },
  address: {
    dataName: 'snapshot_address_ndjson',
    request: `
      SELECT (exported.payload::jsonb || jsonb_build_object(
        'current', CASE WHEN current_entity.id IS NULL THEN NULL ELSE
          jsonb_build_object('labels', current_entity.labels, 'meta', current_entity.meta) END
      ))::text AS snapshot_address_ndjson
      FROM ban.snapshot_address_ndjson(
        $1::timestamptz,    -- at
        $2::uuid[],         -- ids
        $3::uuid[],         -- common_toponym_ids
        $4::uuid[],         -- district_ids
        $5::text[]          -- departements
      ) AS exported(payload)
      LEFT JOIN ban.address current_entity
        ON current_entity.id = (exported.payload::jsonb #>> '{data,id}')::uuid
    `,
    params: ['at', 'address_ids', 'common_toponym_ids', 'district_ids', 'departements'],
  },
} satisfies ExportRequestConfigs
