import { InvalidEnrichment, canonicalBanUuid, record, sourceHash } from '@ban/shared-lib'

export const prepareEnrichmentRequest = (content: unknown) => {
  let input = content
  try {
    if (typeof input === 'string') input = JSON.parse(input)
  } catch {
    throw new InvalidEnrichment()
  }
  if (
    !record(input) ||
    typeof input.id !== 'string' ||
    !/^[\w.-]{1,128}$/.test(input.id) ||
    !Array.isArray(input.rows) ||
    !input.rows.length ||
    input.rows.length > 100_000 ||
    !input.rows.every(record) ||
    (input.meta !== undefined && !record(input.meta))
  )
    throw new InvalidEnrichment()
  const indexes = new Set<number>()
  for (const row of input.rows) {
    if (
      !Number.isSafeInteger(row.__balRowIndex) ||
      Number(row.__balRowIndex) < 0 ||
      indexes.has(Number(row.__balRowIndex))
    )
      throw new InvalidEnrichment()
    indexes.add(Number(row.__balRowIndex))
  }
  const rows = input.rows.map((row) => {
    const canonical = { ...row }
    for (const field of ['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse']) {
      if (typeof canonical[field] === 'string')
        canonical[field] = canonicalBanUuid(canonical[field])
    }
    return canonical
  })
  return {
    ...input,
    rows,
    meta: { ...(input.meta ?? {}), enrichmentSourceHash: sourceHash(input.id, rows) },
  }
}
