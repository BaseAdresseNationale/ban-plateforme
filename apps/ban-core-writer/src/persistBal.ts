import type { Pool, PoolClient } from 'pg'

import type { BalMessage } from '@ban/rabbitmq'
import { canonicalBanUuid, hasCompleteBanIds } from '@ban/shared-lib'

import type { DepositProgress } from './deposit.js'
import { InvalidBalError, PermanentWriterError } from './errors.js'
import { getBanObjectsFromBalRows } from './helper.js'

type BanObjects = ReturnType<typeof getBanObjectsFromBalRows>

// Caractères supprimés par String.trim(), pour retrouver les COG historiques à la lecture.
const cogPadding =
  ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007' +
  '\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

export class BalLifecycleRegressionError extends PermanentWriterError {
  constructor() {
    super('BAL refusée : des Ban-ID manquent pour une commune déjà intégrée avec cycle de vie')
    this.name = 'BalLifecycleRegressionError'
  }
}

async function assertActiveParents(
  client: PoolClient,
  table: 'common_toponym' | 'address',
  ids: string[],
) {
  const unique = [...new Set(ids)].sort()
  if (!unique.length) return
  const { rows } = await client.query(
    `SELECT id FROM ban.${table} WHERE id = ANY($1::uuid[]) AND "isActive" FOR SHARE`,
    [unique],
  )
  if (rows.length !== unique.length) throw new PermanentWriterError('Parent BAN absent ou inactif')
}

async function writePostgres(client: PoolClient, objects: BanObjects) {
  const jsonArray = (value: unknown) => (value as unknown[]).map((item) => JSON.stringify(item))
  for (const district of Object.values(objects.districts)) {
    await client.query(
      `UPDATE ban.district AS d SET labels = $2::jsonb[], "updateDate" = now(),
         meta = d.meta || ($3::jsonb - 'insee'),
         config = COALESCE(d.config, '{}') || '{"balLifecycle":true}'::jsonb
       WHERE d.id = $1 AND d."isActive" AND (d.labels, d.meta, d.config) IS DISTINCT FROM
         ($2::jsonb[], d.meta || ($3::jsonb - 'insee'),
          COALESCE(d.config, '{}') || '{"balLifecycle":true}'::jsonb)`,
      [district.id, jsonArray(district.labels), district.meta],
    )
  }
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
  progress?: DepositProgress,
  lookupEnabled = false,
) {
  if (!message.rows.length) throw new InvalidBalError('BAL vide')
  for (const row of message.rows) {
    if (!row.commune_insee?.trim()) throw new InvalidBalError('Code INSEE manquant')
    const rawNumber = row.numero
    const number = String(rawNumber ?? '').trim()
    if (
      (rawNumber !== undefined &&
        rawNumber !== null &&
        typeof rawNumber !== 'number' &&
        typeof rawNumber !== 'string') ||
      (number && (!/^\d+$/.test(number) || Number(number) > 99_999))
    ) {
      throw new InvalidBalError('Numéro BAL invalide : entier de 0 à 99999 attendu')
    }
  }
  if (progress?.deposit.postgres_done && progress.deposit.with_ids === null) {
    throw new Error('Décision de persistance durable absente')
  }
  const withIds = progress?.deposit.postgres_done
    ? progress.deposit.with_ids === true
    : hasCompleteBanIds(message.rows)
  let objects: BanObjects
  try {
    objects = getBanObjectsFromBalRows(message.rows, 'fra', withIds)
  } catch (error) {
    if (error instanceof TypeError) throw new InvalidBalError(error.message)
    throw error
  }
  const codes = [...new Set(message.rows.map((row) => row.commune_insee?.trim()))].sort()
  const districts = new Map<string, string>()
  let inconsistent = false
  for (const row of message.rows) {
    if (!row.id_ban_commune) continue
    const id = canonicalBanUuid(row.id_ban_commune)
    const cog = row.commune_insee?.trim() ?? ''
    if (districts.has(id) && districts.get(id) !== cog) {
      inconsistent = true
    }
    districts.set(id, cog)
  }
  const districtIds = [...districts.keys()].sort()
  const lockKeys = [
    ...codes.map((code) => `cog:${code}`),
    ...districtIds.map((id) => `id:${id}`),
  ].sort()
  const client = progress?.client ?? (await pool.connect())
  const locked: string[] = []
  try {
    // Verrous de session : la publication reste sérialisée après le COMMIT PostgreSQL.
    for (const code of lockKeys) {
      await client.query('SELECT pg_advisory_lock(182015, hashtext($1))', [code])
      locked.push(code)
    }
    if (progress?.deposit.completed) return
    if (progress) {
      const newer = await client.query(
        'SELECT 1 FROM ban.writer_partition WHERE key = ANY($1::text[]) AND rank > $2::bigint LIMIT 1',
        [lockKeys, progress.deposit.rank],
      )
      if (newer.rows.length)
        throw new PermanentWriterError('Dépôt dépassé par une intégration plus récente')
    }
    const resuming = withIds && districtIds.length > 0 && progress?.deposit.postgres_done
    await client.query('BEGIN')
    try {
      if (!withIds) {
        const { rows } = await client.query(
          `WITH districts AS (
             SELECT id, meta, config FROM ban.district
             UNION ALL SELECT id, meta, config FROM ban.district_h
           )
           SELECT 1 FROM districts d WHERE
           (btrim(d.meta->'insee'->>'cog', $3) = ANY($1::text[]) OR d.id = ANY($2::uuid[]))
           AND (d.config->>'balLifecycle' = 'true'
             OR EXISTS (SELECT 1 FROM ban.common_toponym t WHERE t."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.common_toponym_h t WHERE t."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.address a WHERE a."districtID" = d.id)
             OR EXISTS (SELECT 1 FROM ban.address_h a WHERE a."districtID" = d.id)) LIMIT 1`,
          [codes, districtIds, cogPadding],
        )
        if (rows.length) throw new BalLifecycleRegressionError()
      }
      if (inconsistent)
        throw new InvalidBalError('Codes INSEE contradictoires pour la même commune')
      // Le premier contrôle sous verrou valide le code du message. Le reçu et son
      // empreinte lient ensuite la reprise Mongo aux données réellement écrites.
      if (resuming) {
        const lockedPartitions = await client.query(
          'SELECT key FROM ban.writer_partition WHERE key = ANY($1::text[]) AND rank = $2::bigint',
          [lockKeys, progress.deposit.rank],
        )
        if (lockedPartitions.rows.length !== lockKeys.length)
          throw new PermanentWriterError('Rang de publication non confirmé')
        // FOR SHARE seul ne couvre pas une nouvelle attribution (ligne absente).
        // En reprise uniquement, protéger le contrôle jusqu'à la bascule Mongo.
        await client.query('LOCK TABLE ban.district IN SHARE MODE')
        const { rows } = await client.query(
          `SELECT id FROM ban.district WHERE id = ANY($1::uuid[]) AND "isActive"
             AND NULLIF(btrim(meta->'insee'->>'cog', $2), '') IS NOT NULL
           ORDER BY id FOR SHARE`,
          [districtIds, cogPadding],
        )
        if (rows.length !== districtIds.length)
          throw new PermanentWriterError('Commune absente, inactive ou sans code INSEE')
        // Ne pas republier sous un code depuis réattribué à une autre commune.
        const reassigned = await client.query(
          `SELECT 1 FROM ban.district d
           JOIN unnest($1::uuid[], $2::text[]) AS frozen(id, cog)
             ON btrim(d.meta->'insee'->>'cog', $3) = frozen.cog
           WHERE d."isActive" AND d.id <> frozen.id LIMIT 1`,
          [districtIds, districtIds.map((id) => districts.get(id)), cogPadding],
        )
        if (reassigned.rows.length)
          throw new PermanentWriterError('Code INSEE réattribué à une autre commune')
      } else if (districtIds.length) {
        const { rows } = await client.query(
          `SELECT id FROM ban.district WHERE "isActive" AND
           (id, btrim(meta->'insee'->>'cog', $3)) IN (SELECT * FROM unnest($1::uuid[], $2::text[]))
           ORDER BY id FOR SHARE`,
          [districtIds, districtIds.map((id) => districts.get(id)), cogPadding],
        )
        if (rows.length !== districtIds.length) {
          throw new PermanentWriterError('Commune absente, inactive ou code INSEE modifié')
        }
      }
      if (!progress?.deposit.postgres_done) {
        if (withIds) await writePostgres(client, objects)
        if (progress) {
          for (const key of lockKeys) {
            await client.query(
              'INSERT INTO ban.writer_partition (key, rank) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET rank=EXCLUDED.rank',
              [key, progress.deposit.rank],
            )
          }
          await client.query(
            'UPDATE ban.writer_deposit SET postgres_done=true, with_ids=$2 WHERE id=$1',
            [message.id, withIds],
          )
        }
      }
      if (resuming) await publish(objects, withIds)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
    if (progress) {
      progress.deposit.postgres_done = true
      progress.deposit.with_ids = withIds
    }
    // Un échec Mongo ne supprime pas la preuve durable d'intégration PostgreSQL.
    if (!resuming) await publish(objects, withIds)
    if (progress && withIds && lookupEnabled) {
      // La clôture et la demande de projection sont indivisibles. Aucune préparation
      // Lookup ni connexion au broker n’intervient dans le budget du dépôt.
      await client.query(
        `WITH closed AS (
           UPDATE ban.writer_deposit SET completed=true WHERE id=$1 AND NOT completed RETURNING rank
         )
         INSERT INTO ban.writer_lookup_outbox(rank, payload) SELECT rank, $2 FROM closed`,
        [message.id, JSON.stringify(message)],
      )
    } else if (progress)
      await client.query('UPDATE ban.writer_deposit SET completed=true WHERE id=$1', [message.id])
  } finally {
    try {
      for (const code of locked.reverse()) {
        await client.query('SELECT pg_advisory_unlock(182015, hashtext($1))', [code])
      }
      if (!progress) client.release()
    } catch {
      if (!progress) client.release(true)
      else progress.broken = true
    }
  }
}
