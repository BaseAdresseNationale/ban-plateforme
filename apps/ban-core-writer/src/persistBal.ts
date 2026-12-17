import type { Pool, PoolClient } from 'pg'

import type { BalMessage } from '@ban/rabbitmq'

import { getBanObjectsFromBalRows, isToponymWithoutAddress } from './helper.js'

type BanObjects = ReturnType<typeof getBanObjectsFromBalRows>

export class BalLifecycleRegressionError extends Error {
  constructor() {
    super('BAL refusée : des Ban-ID manquent pour une commune déjà intégrée avec cycle de vie')
    this.name = 'BalLifecycleRegressionError'
  }
}

async function assertActiveParents(
  client: PoolClient,
  table: 'district' | 'common_toponym' | 'address',
  ids: string[],
) {
  const unique = [...new Set(ids)].sort()
  if (!unique.length) return
  const { rows } = await client.query(
    `SELECT id FROM ban.${table} WHERE id = ANY($1::uuid[]) AND "isActive" FOR SHARE`,
    [unique],
  )
  if (rows.length !== unique.length) throw new Error('Parent BAN absent ou inactif')
}

async function writePostgres(client: PoolClient, objects: BanObjects) {
  const jsonArray = (value: unknown) => (value as unknown[]).map((item) => JSON.stringify(item))
  for (const district of Object.values(objects.districts)) {
    await client.query(
      `INSERT INTO ban.district AS d (id, labels, "updateDate", meta, config)
       VALUES ($1, $2::jsonb[], now(), $3, '{"balLifecycle":true}')
       ON CONFLICT (id) DO UPDATE SET labels = EXCLUDED.labels, "updateDate" = now(),
         meta = COALESCE(d.meta, '{}') || EXCLUDED.meta,
         config = COALESCE(d.config, '{}') || EXCLUDED.config
       WHERE d."isActive" AND (d.labels, d.meta, d.config) IS DISTINCT FROM
         (EXCLUDED.labels, COALESCE(d.meta, '{}') || EXCLUDED.meta,
          COALESCE(d.config, '{}') || EXCLUDED.config)`,
      [district.id, jsonArray(district.labels), district.meta],
    )
  }
  await assertActiveParents(client, 'district', Object.keys(objects.districts))
  for (const toponym of Object.values(objects.commonToponyms)) {
    await client.query(
      `INSERT INTO ban.common_toponym AS t (id, "districtID", labels, geometry, "updateDate", meta)
       VALUES ($1, $2, $3::jsonb[], $4, now(), $5)
       ON CONFLICT (id) DO UPDATE SET "districtID" = EXCLUDED."districtID",
         labels = EXCLUDED.labels, geometry = EXCLUDED.geometry, "updateDate" = now(),
         meta = COALESCE(t.meta, '{}') || EXCLUDED.meta
       WHERE t."isActive" AND (t."districtID", t.labels, t.geometry, t.meta) IS DISTINCT FROM
         (EXCLUDED."districtID", EXCLUDED.labels, EXCLUDED.geometry,
          COALESCE(t.meta, '{}') || EXCLUDED.meta)`,
      [toponym.id, toponym.districtID, jsonArray(toponym.labels), toponym.geometry, toponym.meta],
    )
  }
  const parents = Object.values(objects.addresses).flatMap((address) => [
    address.mainCommonToponymID as string,
    ...(address.secondaryCommonToponymIDs as string[]),
  ])
  await assertActiveParents(client, 'common_toponym', [
    ...Object.keys(objects.commonToponyms),
    ...parents,
  ])
  for (const address of Object.values(objects.addresses)) {
    await client.query(
      `INSERT INTO ban.address AS a
         (id, "districtID", "mainCommonToponymID", "secondaryCommonToponymIDs",
          number, suffix, labels, positions, certified, "updateDate", meta)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb[], $8::jsonb[], $9, now(), $10)
       ON CONFLICT (id) DO UPDATE SET "districtID" = EXCLUDED."districtID",
         "mainCommonToponymID" = EXCLUDED."mainCommonToponymID",
         "secondaryCommonToponymIDs" = EXCLUDED."secondaryCommonToponymIDs",
         number = EXCLUDED.number, suffix = EXCLUDED.suffix, labels = EXCLUDED.labels,
         positions = EXCLUDED.positions, certified = EXCLUDED.certified,
         "updateDate" = now(), meta = COALESCE(a.meta, '{}') || EXCLUDED.meta
       WHERE a."isActive" AND
         (a."districtID", a."mainCommonToponymID", a."secondaryCommonToponymIDs",
          a.number, a.suffix, a.labels, a.positions, a.certified, a.meta) IS DISTINCT FROM
         (EXCLUDED."districtID", EXCLUDED."mainCommonToponymID", EXCLUDED."secondaryCommonToponymIDs",
          EXCLUDED.number, EXCLUDED.suffix, EXCLUDED.labels, EXCLUDED.positions,
          EXCLUDED.certified, COALESCE(a.meta, '{}') || EXCLUDED.meta)`,
      [
        address.id,
        address.districtID,
        address.mainCommonToponymID,
        address.secondaryCommonToponymIDs,
        address.number === null ? null : Number(address.number),
        address.suffix ?? null,
        jsonArray(address.labels),
        jsonArray(address.positions),
        address.certified,
        address.meta,
      ],
    )
  }
  await assertActiveParents(client, 'address', Object.keys(objects.addresses))
}

export async function persistBal(
  pool: Pool,
  message: BalMessage,
  publish: (objects: BanObjects, withIds: boolean) => Promise<void>,
) {
  if (!message.rows.length) throw new Error('BAL vide')
  for (const row of message.rows) {
    if (!row.commune_insee?.trim()) throw new Error('Code INSEE manquant')
    const number = row.numero?.trim() ?? ''
    if (number && (!/^\d+$/.test(number) || Number(number) > 99_999)) {
      throw new Error('Numéro BAL invalide : entier de 0 à 99999 attendu')
    }
  }
  const withIds = message.rows.every(
    (row) =>
      row.id_ban_commune &&
      row.id_ban_toponyme &&
      (!row.numero?.trim() || isToponymWithoutAddress(row) || row.id_ban_adresse),
  )
  const objects = getBanObjectsFromBalRows(message.rows, 'fra', withIds)
  const codes = [...new Set(message.rows.map((row) => row.commune_insee?.trim()))].sort()
  const districtIds = [
    ...new Set(message.rows.flatMap((row) => (row.id_ban_commune ? [row.id_ban_commune] : []))),
  ].sort()
  const lockKeys = [
    ...codes.map((code) => `cog:${code}`),
    ...districtIds.map((id) => `id:${id}`),
  ].sort()
  const client = await pool.connect()
  const locked: string[] = []
  try {
    // Verrous de session : la publication reste sérialisée après le COMMIT PostgreSQL.
    for (const code of lockKeys) {
      await client.query('SELECT pg_advisory_lock(182015, hashtext($1))', [code])
      locked.push(code)
    }
    await client.query('BEGIN')
    try {
      if (withIds) await writePostgres(client, objects)
      else {
        const { rows } = await client.query(
          `WITH districts AS (
             SELECT id, meta, config FROM ban.district
             UNION ALL SELECT id, meta, config FROM ban.district_h
           )
           SELECT 1 FROM districts d WHERE
           (d.meta->'insee'->>'cog' = ANY($1::text[]) OR d.id = ANY($2::uuid[]))
           AND (d.config->>'balLifecycle' = 'true'
             OR EXISTS (SELECT 1 FROM ban.common_toponym t WHERE t."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.common_toponym_h t WHERE t."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.address a WHERE a."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.address_h a WHERE a."districtID" = d.id)) LIMIT 1`,
          [codes, districtIds],
        )
        if (rows.length) throw new BalLifecycleRegressionError()
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
    // Un échec Mongo ne supprime pas la preuve durable d'intégration PostgreSQL.
    await publish(objects, withIds)
  } finally {
    try {
      for (const code of locked.reverse()) {
        await client.query('SELECT pg_advisory_unlock(182015, hashtext($1))', [code])
      }
      client.release()
    } catch {
      client.release(true)
    }
  }
}
