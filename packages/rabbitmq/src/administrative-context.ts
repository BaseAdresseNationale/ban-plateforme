/** Transport partagé entre ban-district-admin et ban-core-writer, sans accès externe. */
export interface AdministrativeArea {
  code: string
  name: string
}

export interface AdministrativeContextUpdate {
  districtId: string
  sourceCog: string
  contentHash: string
  revision: number
  reference: {
    name: '@etalab/decoupage-administratif'
    version: string
    millesime: string
    files: Record<'communes' | 'departements' | 'regions', { url: string; sha256: string }>
  }
  context: {
    code: string
    name: string
    type: string
    department?: AdministrativeArea
    region?: AdministrativeArea
    population?: number
    postalCodes?: string[]
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 512
const area = (value: unknown) =>
  value === undefined || (record(value) && text(value.code) && text(value.name))

/** Validation de l'enveloppe ; résolution de la référence et empreinte restent au producteur. */
export function parseAdministrativeContextUpdate(value: unknown): AdministrativeContextUpdate {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value
  if (!record(parsed) || !record(parsed.context) || !record(parsed.reference)) {
    throw new Error('Invalid administrative context update')
  }
  const { context, reference } = parsed
  if (
    // Comme PostgreSQL et le producteur, accepter aussi les UUID historiques sans bits de version.
    typeof parsed.districtId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.districtId) ||
    typeof parsed.sourceCog !== 'string' ||
    !/^(?:[0-9]{5}|2[AB][0-9]{3})$/.test(parsed.sourceCog) ||
    typeof parsed.contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(parsed.contentHash) ||
    !Number.isSafeInteger(parsed.revision) ||
    Number(parsed.revision) < 1 ||
    context.code !== parsed.sourceCog ||
    !text(context.name) ||
    !text(context.type) ||
    !area(context.department) ||
    !area(context.region) ||
    (context.population !== undefined &&
      (!Number.isSafeInteger(context.population) || Number(context.population) < 0)) ||
    (context.postalCodes !== undefined &&
      (!Array.isArray(context.postalCodes) ||
        !context.postalCodes.every(
          (code) => typeof code === 'string' && /^[0-9]{5}$/.test(code),
        ))) ||
    reference.name !== '@etalab/decoupage-administratif' ||
    typeof reference.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(reference.version) ||
    typeof reference.millesime !== 'string' ||
    !/^\d{4}$/.test(reference.millesime) ||
    !record(reference.files)
  )
    throw new Error('Invalid administrative context update')
  const files = reference.files
  for (const kind of ['communes', 'departements', 'regions']) {
    const file = files[kind]
    if (
      !record(file) ||
      !text(file.url) ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    ) {
      throw new Error('Invalid administrative context provenance')
    }
  }
  return parsed as unknown as AdministrativeContextUpdate
}
