import { createHash } from 'node:crypto'

import type { Pool, PoolClient } from 'pg'

import type { BalMessage } from '@ban/rabbitmq'

import { InvalidBalError, PermanentWriterError } from './errors.js'
import { hasStructuredPostal } from './helper.js'

export interface Deposit {
  id: string
  fingerprint: string
  rank: string
  postgres_done: boolean
  with_ids: boolean | null
  completed: boolean
  retry_count: number
  disposition: 'ready' | 'waiting' | 'quarantine'
  due_at: Date | null
}

export interface DepositProgress {
  client: PoolClient
  deposit: Deposit
  broken?: boolean
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const fields = value as Record<string, unknown>
    return `{${Object.keys(fields)
      .sort()
      .filter((key) => fields[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(fields[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const fingerprint = (content: unknown) =>
  createHash('sha256').update(canonical(content)).digest('hex')

export function parseWriterMessage(content: unknown): BalMessage {
  let value: unknown
  try {
    value = typeof content === 'string' ? JSON.parse(content) : content
  } catch {
    throw new InvalidBalError('Message JSON invalide')
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !value.id.trim() ||
    !('rows' in value) ||
    !Array.isArray(value.rows) ||
    value.rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
  ) {
    throw new InvalidBalError('Identité ou lignes BAL invalides')
  }
  return value as BalMessage
}

/** Le verrou du dépôt couvre traitement et transfert ; aucun compteur en mémoire. */
export async function withDeposit<T>(
  pool: Pool,
  message: BalMessage,
  run: (progress: DepositProgress) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let locked = false
  try {
    await client.query('SELECT pg_advisory_lock(182016, hashtext($1))', [message.id])
    locked = true
    await client.query('BEGIN')
    let deposit: Deposit
    try {
      // Sérialisation de la première réception durable, indépendamment des communes.
      await client.query('SELECT pg_advisory_xact_lock(182017, 0)')
      const existing = await client.query<Deposit>('SELECT * FROM ban.writer_deposit WHERE id=$1', [
        message.id,
      ])
      // L’ancien writer doit aussi refuser de reprendre une projection qu’il ignore.
      const postal = hasStructuredPostal(message.rows)
      const digest = fingerprint(postal ? ['postal-v1', message] : message)
      if (existing.rows[0]) {
        deposit = existing.rows[0]
        if (deposit.fingerprint !== digest) {
          if (!postal || deposit.fingerprint !== fingerprint(message)) {
            throw new PermanentWriterError(
              'Identifiant de dépôt réutilisé avec un contenu différent',
            )
          }
          // Un doublon terminé ne réécrit ni PostgreSQL ni MongoDB.
          if (!deposit.completed) {
            throw new PermanentWriterError('Reprise avec une projection postale incompatible')
          }
        }
      } else {
        const inserted = await client.query<Deposit>(
          'INSERT INTO ban.writer_deposit (id, fingerprint) VALUES ($1, $2) RETURNING *',
          [message.id, digest],
        )
        deposit = inserted.rows[0]
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
    const progress: DepositProgress = { client, deposit }
    try {
      return await run(progress)
    } finally {
      if (progress.broken) locked = false
    }
  } finally {
    try {
      if (locked)
        await client.query('SELECT pg_advisory_unlock(182016, hashtext($1))', [message.id])
      client.release(!locked)
    } catch {
      client.release(true)
    }
  }
}
