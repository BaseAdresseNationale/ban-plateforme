import { randomUUID } from 'node:crypto'

import type { DestinationPolicy } from './destinations.js'
import type { Database } from './repository.js'

export interface Account {
  id: string
  role: 'user' | 'admin'
  email?: string
  session?: boolean
}
// Le sujet ProConnect est opaque. Il ne suit pas le format des comptes techniques.
export const validOwner = (value: string) =>
  value.length > 0 && [...value].length <= 255 && !/\p{Cc}/u.test(value)

export class SubscriptionError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export interface SubscriptionStore {
  create(account: Account, input: unknown): Promise<Record<string, unknown>>
  list(account: Account, owner?: string): Promise<Record<string, unknown>[]>
  get(account: Account, id: string): Promise<Record<string, unknown> | undefined>
  patch(account: Account, id: string, input: unknown): Promise<Record<string, unknown> | undefined>
  remove(account: Account, id: string): Promise<boolean>
}
const columns =
  'id, "subscriptionName", "webhookUrl", "districtsToFollow", "statusesToFollow", "isActive", "createdBy", "createdByEmail", "createdAt"'
const mutable = ['subscriptionName', 'isActive', 'statusesToFollow', 'districtsToFollow']
const invalid = () => new SubscriptionError(400, 'Données invalides')
function fields(input: unknown, create: boolean) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  const body = input as Record<string, unknown>
  const allowed = create
    ? [...mutable.filter((key) => key !== 'isActive'), 'webhookUrl', 'createdBy', 'createdByEmail']
    : mutable
  if (
    Object.keys(body).some((key) => !allowed.includes(key)) ||
    (!create && !Object.keys(body).length)
  )
    throw invalid()
  const result: Record<string, unknown> = {}
  for (const key of mutable) {
    if (body[key] === undefined) continue
    const value = body[key]
    if (
      key === 'subscriptionName' &&
      value !== null &&
      (typeof value !== 'string' || value.length > 255)
    )
      throw invalid()
    if (key === 'isActive' && typeof value !== 'boolean') throw invalid()
    if (key === 'districtsToFollow' || key === 'statusesToFollow') {
      const max = key === 'districtsToFollow' ? 10000 : 4
      if (
        !Array.isArray(value) ||
        value.length > max ||
        value.some(
          (v) =>
            typeof v !== 'string' ||
            (key === 'districtsToFollow'
              ? !/^(?:\d{5}|2[AB]\d{3})$/.test(v)
              : !['success', 'error', 'warning', 'info'].includes(v)),
        )
      )
        throw invalid()
      result[key] = [...new Set(value)]
      continue
    }
    result[key] = value
  }
  return { body, values: result }
}
export function createSubscriptionStore(
  database: Database,
  destination: DestinationPolicy,
): SubscriptionStore {
  const permitted = (account: Account) => account.role === 'admin'
  return {
    async create(account, input) {
      const { body, values } = fields(input, true)
      if (body.createdBy !== null && body.createdBy !== undefined && body.createdBy !== account.id)
        throw new SubscriptionError(403, 'Propriétaire non autorisé')
      if (typeof body.webhookUrl !== 'string') throw invalid()
      await destination(body.webhookUrl)
      try {
        const result = await database.query(
          `INSERT INTO ban.subscribers
          (id, "subscriptionName", "webhookUrl", "districtsToFollow", "statusesToFollow", "createdBy", "createdByEmail", "createdAt")
          VALUES ($1::uuid,$2,$3,$4::varchar[],$5::varchar[],$6,$7,clock_timestamp()) RETURNING ${columns}`,
          [
            randomUUID(),
            values.subscriptionName ?? null,
            body.webhookUrl,
            values.districtsToFollow ?? [],
            values.statusesToFollow ?? ['error', 'warning'],
            account.id,
            account.session ? account.email : null,
          ],
        )
        return result.rows[0]
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '23505')
          throw new SubscriptionError(409, 'URL webhook déjà utilisée')
        throw error
      }
    },
    async list(account, owner) {
      if (owner !== undefined && !validOwner(owner)) throw invalid()
      if (!permitted(account) && owner !== undefined && owner !== account.id)
        throw new SubscriptionError(403, 'Propriétaire non autorisé')
      return (
        await database.query(
          `SELECT ${columns} FROM ban.subscribers
        WHERE ($1::text IS NULL OR "createdBy"=$1) ORDER BY "createdAt" DESC`,
          [permitted(account) ? (owner ?? null) : account.id],
        )
      ).rows
    },
    async get(account, id) {
      return (
        await database.query(
          `SELECT ${columns} FROM ban.subscribers WHERE id=$1::uuid AND ($2::boolean OR "createdBy"=$3)`,
          [id, permitted(account), account.id],
        )
      ).rows[0]
    },
    async patch(account, id, input) {
      const { values } = fields(input, false)
      const keys = Object.keys(values)
      const sql = `UPDATE ban.subscribers SET ${keys.map((key, i) => `"${key}"=$${i + 4}`).join(',')}
        WHERE id=$1::uuid AND ($2::boolean OR "createdBy"=$3) RETURNING ${columns}`
      const args = [id, permitted(account), account.id, ...keys.map((key) => values[key])]
      if (values.isActive !== false) return (await database.query(sql, args)).rows[0]

      const client = await database.connect()
      try {
        await client.query('BEGIN')
        const subscription = (await client.query(sql, args)).rows[0]
        // Une seconde requête voit aussi les envois validés pendant l'attente du verrou.
        if (subscription) {
          await client.query(
            `UPDATE ban_report.delivery SET state='cancelled',last_reason='subscription_disabled',
              finished_at=clock_timestamp(),lease_until=NULL
            WHERE subscription_id=$1::uuid AND state IN ('pending','inflight')`,
            [id],
          )
        }
        await client.query('COMMIT')
        return subscription
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      } finally {
        client.release()
      }
    },
    async remove(account, id) {
      return (
        (
          await database.query(
            'DELETE FROM ban.subscribers WHERE id=$1::uuid AND ($2::boolean OR "createdBy"=$3) RETURNING id',
            [id, permitted(account), account.id],
          )
        ).rows.length > 0
      )
    },
  }
}
