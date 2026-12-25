import { createHash, timingSafeEqual } from 'node:crypto'
import { open } from 'node:fs/promises'

export interface ReportAccount {
  id: string
  role: 'user' | 'admin'
  tokenSha256: string
}
const invalid = () => new Error('Invalid report account configuration')
export function parseAccounts(
  input: unknown,
  internalTokens: readonly string[] = [],
): ReportAccount[] {
  if (!Array.isArray(input) || input.length > 1000) throw invalid()
  const ids = new Set<string>(),
    hashes = new Set<string>()
  const internalHashes = internalTokens.map((token) =>
    createHash('sha256').update(token).digest('hex'),
  )
  return input.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid()
    const row = item as Record<string, unknown>
    if (
      Object.keys(row).sort().join(',') !== 'id,role,tokenSha256' ||
      typeof row.id !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(row.id) ||
      (row.role !== 'user' && row.role !== 'admin') ||
      typeof row.tokenSha256 !== 'string' ||
      !/^[a-fA-F0-9]{64}$/.test(row.tokenSha256)
    )
      throw invalid()
    const hash = row.tokenSha256.toLowerCase()
    if (ids.has(row.id) || hashes.has(hash) || internalHashes.includes(hash)) throw invalid()
    ids.add(row.id)
    hashes.add(hash)
    return { id: row.id, role: row.role, tokenSha256: hash }
  })
}
export async function loadAccounts(
  path: string | undefined,
  internalTokens: readonly string[] = [],
) {
  if (!path) return []
  let file: Awaited<ReturnType<typeof open>> | undefined
  try {
    file = await open(path, 'r')
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 256 * 1024) throw invalid()
    const buffer = Buffer.alloc(256 * 1024 + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 256 * 1024) throw invalid()
    return parseAccounts(JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')), internalTokens)
  } catch {
    throw invalid()
  } finally {
    await file?.close()
  }
}
export function authenticateAccount(
  header: string | undefined,
  accounts: readonly ReportAccount[],
) {
  const match = /^Token ([^\s]{36})$/i.exec(header ?? '')
  if (!match) return undefined
  const hash = createHash('sha256').update(match[1]).digest()
  return accounts.find((account) => timingSafeEqual(hash, Buffer.from(account.tokenSha256, 'hex')))
}

// Une seule écriture conditionnelle, comme pour les sessions ouvertes par ProConnect.
// Ni l’identifiant brut ni son empreinte ne quittent la façade vers ban-report.
export function createSessionReader(database: {
  query(sql: string, values: string[]): Promise<{ rows: Record<string, unknown>[] }>
}) {
  return async (session: string) => {
    const hash = createHash('sha256').update(session).digest('hex')
    const { rows } = await database.query(
      `UPDATE ban.session SET "lastSeenAt" = statement_timestamp()
       WHERE "tokenHash" = $1 AND "expiresAt" > statement_timestamp()
         AND "lastSeenAt" > statement_timestamp() - interval '2 hours'
       RETURNING sub, email`,
      [hash],
    )
    const owner = rows[0]
    if (!owner) return
    if (
      rows.length !== 1 ||
      typeof owner.sub !== 'string' ||
      !owner.sub ||
      typeof owner.email !== 'string' ||
      !owner.email
    )
      throw new Error('Invalid session owner')
    return { id: owner.sub, email: owner.email }
  }
}
