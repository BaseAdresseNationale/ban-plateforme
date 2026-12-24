import type { BalRow } from '@ban/rabbitmq'
import { parseAdministrativeContextUpdate } from '@ban/rabbitmq/pipeline'
import { canonicalBanUuid, getBalObjectIds } from '@ban/shared-lib'

const legacyDeprecatedId = (value: unknown): { legacyDeprecatedId?: string } => {
  if (value === undefined) return {}
  if (typeof value !== 'string' || !value || value.length > 512) {
    throw new TypeError('Invalid deprecated legacy identifier')
  }
  return { legacyDeprecatedId: value }
}

type Label = {
  isoCode: string
  value: string
}

type Position = {
  type: string
  geometry: {
    type: string
    system: string
    coordinates: (number | string | undefined)[]
    legalMapProjection: { system: string; coordinates: (number | string | undefined)[] }
  }
}

type BalEntity = Record<string, unknown> & {
  id: string
  positions?: Position[]
  meta: {
    ban: Record<string, unknown> & { oldDistrict?: { labels: Label[]; code: string } | null }
    laPoste?: PostalMetadata
    [key: string]: unknown
  }
}

const targetKeys = (value: unknown): { targetKeys?: string[] } => {
  if (value === undefined) return {}
  if (
    !Array.isArray(value) ||
    value.length > 100 ||
    value.some((key) => typeof key !== 'string' || !key || key.length > 1024)
  ) {
    throw new TypeError('Invalid target-key metadata')
  }
  return { targetKeys: [...value] }
}

const addressInterop = (row: Record<string, unknown>) => {
  const provided = row.cle_interop
  const computed = row.ban_enrich_deprecated_cle_interop
  const retained = row.ban_enrich_retained_cle_interop
  for (const value of [provided, computed, retained]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 512)) {
      throw new TypeError('Invalid interop metadata')
    }
  }
  return {
    ...(provided !== undefined || computed !== undefined
      ? {
          interop: {
            ...(provided !== undefined ? { balProvidedKey: provided } : {}),
            ...(computed !== undefined ? { banComputedKey: computed } : {}),
          },
        }
      : {}),
    ...(retained !== undefined ? { interopSelection: { retainedKey: retained } } : {}),
  }
}

export { EMPTY_TOPONYM_BAL_IDENTIFIER, isToponymWithoutAddress } from '@ban/shared-lib'

const getLabelsFromRow =
  (row: BalRow, defaultIsoCode: string = 'fra') =>
  (colName: string) => {
    const label = row[colName]
    if (label && typeof label !== 'string') throw new TypeError('Expected a BAL label string')
    const labels: Label[] =
      typeof label === 'string' && label ? [{ isoCode: defaultIsoCode, value: label }] : []
    Object.entries(row).forEach(([key, value]) => {
      if (key.startsWith(`${colName}_`)) {
        if (typeof value !== 'string') throw new TypeError('Expected a BAL label string')
        const isoCode = key.replace(new RegExp(`^(${colName})_`, 'i'), '')
        labels.push({ isoCode, value })
      }
    })
    return labels
  }

const getItemPositions = (item: { positions?: Position[] } | undefined, row: BalRow) => {
  const position = item?.positions || []
  position.push({
    type: row.position || 'unknown', // TODO : Convert position name to a standard type if needed
    geometry: {
      type: 'Point',
      system: 'WGS84',
      coordinates: [row.long, row.lat],
      legalMapProjection: {
        system: 'Lambert-93', // TODO: Replace with actual projection if available
        coordinates: [row.x, row.y],
      },
    },
  })
  return position
}

type PostalMetadata =
  | { codePostal: string[][]; statuses?: never }
  | {
      codePostal: string[]
      libelleAcheminement: string | null
      libellesAcheminement: Record<string, string>
      statuses: string[]
    }

/** Preserve each code/label pair and all terminal states across position rows. */
const getPostalMetadata = (
  previous: PostalMetadata | undefined,
  row: BalRow,
  structured: boolean,
): PostalMetadata => {
  // Garder la projection historique à l’identique lors des reprises sans contribution postale.
  if (!structured) {
    return { codePostal: row.ban_enrich_code_postal ? [row.ban_enrich_code_postal.split('|')] : [] }
  }
  const enrichment = row.ban_enrich_postal
  const empty = previous?.statuses
    ? previous
    : {
        codePostal: [],
        libelleAcheminement: null,
        libellesAcheminement: {},
        statuses: [],
      }
  if (!enrichment || typeof enrichment !== 'object')
    throw new TypeError('Invalid postal enrichment')
  const { status, codes: incomingCodes, labels: incoming } = enrichment as Record<string, unknown>
  if (
    (status !== 'matched' && status !== 'not-found' && status !== 'ambiguous') ||
    !Array.isArray(incomingCodes) ||
    (status === 'matched' ? incomingCodes.length === 0 : incomingCodes.length !== 0) ||
    !incoming ||
    typeof incoming !== 'object' ||
    Array.isArray(incoming) ||
    Object.keys(incoming).length !== incomingCodes.length ||
    new Set(incomingCodes).size !== incomingCodes.length
  )
    throw new TypeError('Invalid postal enrichment')
  const labels = { ...empty.libellesAcheminement }
  for (const code of incomingCodes) {
    if (typeof code !== 'string' || !/^\d{5}$/.test(code) || !Object.hasOwn(incoming, code))
      throw new TypeError('Invalid postal enrichment')
    const label = (incoming as Record<string, unknown>)[code]
    if (typeof label !== 'string' || !label.trim()) throw new TypeError('Invalid postal enrichment')
    if (labels[code] !== undefined && labels[code] !== label)
      throw new TypeError('Inconsistent postal delivery labels')
    labels[code] = label
  }
  const codes = Object.keys(labels).sort()
  return {
    codePostal: codes,
    libelleAcheminement: codes.length === 1 ? labels[codes[0]] : null,
    libellesAcheminement: labels,
    statuses: [...new Set([...empty.statuses, status])].sort(),
  }
}

// Une colonne CSV textuelle ne change ni la projection ni l’empreinte du dépôt.
export const hasStructuredPostal = (rows: BalRow[]) =>
  rows.some(({ ban_enrich_postal: value }) => value !== undefined && typeof value !== 'string')

export const getBanObjectsFromBalRows = (
  rows: BalRow[],
  defaultIsoCode: string,
  isWithId: boolean = true,
) => {
  const structured = hasStructuredPostal(rows)
  const addresses: Record<string, BalEntity> = {}
  const commonToponyms: Record<string, BalEntity> = {}
  const districts: Record<string, BalEntity> = {}
  const contexts = new Map<string, ReturnType<typeof getAdministrativeContext>>()

  rows.forEach((row) => {
    const getterLabels = getLabelsFromRow(row, defaultIsoCode)
    const cog = row.commune_insee?.trim()
    const legacyFallbackInterop =
      !isWithId && row.ban_enrich_ban_target_keys_district === undefined
        ? {
            DEPRECATED_cleInterop: row.cle_interop || '',
            DEPRECATED_cleInteropBAN: row.ban_enrich_deprecated_cle_interop || '',
          }
        : {}

    const rowIds = getBalObjectIds(row, isWithId, getterLabels('voie_nom')[0]?.value)

    // TODO: Gérer les fusions profondes (plusieurs lignes pour une même entité) cf. oldDistrict

    // District // TODO: Ne plus composer les district à partir des données de la BAL, mais directement à partir de celle de la BDD PostgreSQL
    if (rowIds.idDistrict) {
      // En repli, la clé de projection par code peut réunir plusieurs Ban-ID.
      // Mémoriser le contexte par commune source pour les lignes alternées A, B, A.
      const id = row.id_ban_commune && canonicalBanUuid(row.id_ban_commune)
      if (row.ban_enrich_administrative_context) {
        const context = getAdministrativeContext(row)
        contexts.set(canonicalBanUuid(context.districtId), context)
      }
      const context = id ? contexts.get(id) : undefined
      districts[rowIds.idDistrict] = {
        id: rowIds.idDistrict,
        ...(context && context.sourceCog === cog ? { administrativeContext: context } : {}),
        labels: getterLabels('commune_nom') || [],
        meta: {
          ban: {
            source: row.source || '',
            hashIdFix: row.ban_enrich_hash_id_fix || '',
            ...targetKeys(row.ban_enrich_ban_target_keys_district),
            ...legacyFallbackInterop,
            ...legacyDeprecatedId(row.ban_enrich_legacy_deprecated_id_district),
          },
          dgfip: {
            codeDepartement: row.code_departement || '',
          },
          insee: {
            cog: cog || '',
            mainCog: row.ban_enrich_main_cog || cog,
            mainId: row.id_ban_commune || '',
            isMain: row.ban_enrich_is_main_cog || true,
          },
        },
        legalityDate: row.date_der_maj || '',
        lastRecordDate: new Date().toISOString(), // Assuming last record date is now
      }
    }

    // Toponym
    if (rowIds.idCommonToponym) {
      commonToponyms[rowIds.idCommonToponym] = {
        ...(commonToponyms?.[rowIds.idCommonToponym] || {}),
        id: rowIds.idCommonToponym,
        districtID: rowIds.idDistrict,
        district: districts[rowIds.idDistrict as string] || {},
        labels: getterLabels('voie_nom') || [],
        // certified: row.certification_commune !== undefined && [1, '1', 'oui', 'true', true].includes(row.certification_commune), // TODO: Add certified field if available
        geometry: {
          type: 'Point',
          coordinates: [row.long, row.lat],
        },
        meta: {
          ban: {
            category: row.ban_categorie || 'voie',
            source: row.source || '',
            sourceNomVoie: row.ban_source_nom_voie || '', // TODO: WHAT IS THIS?
            hashIdFix: row.ban_enrich_hash_id_fix || '',
            DEPRECATED_groupId: row.slug || '',
            ...targetKeys(row.ban_enrich_ban_target_keys_toponym),
            ...legacyFallbackInterop,
            ...legacyDeprecatedId(row.ban_enrich_legacy_deprecated_id_toponym),
          },
          dgfip: {
            cadastre: (row.cadastre_parcelles || row.cad_parcelles || null)?.split('|') || [],
            DEPRECATED_codeFantoir: row.ban_enrich_code_fantoir || '',
          },
          insee: {
            cog: cog || '',
            mainCog: row.ban_enrich_main_cog || '',
            mainId: row.id_ban_commune || '',
            isMain: row.ban_enrich_is_main_cog || '',
          },
          laPoste: getPostalMetadata(
            commonToponyms[rowIds.idCommonToponym]?.meta?.laPoste,
            row,
            structured,
          ),
        },
        legalityDate: row.date_der_maj || '',
        lastRecordDate: new Date().toISOString(), // Assuming last record date is now
      }
    }

    // Address
    if (rowIds.idAddress) {
      addresses[rowIds.idAddress] = {
        ...(addresses?.[rowIds.idAddress] || {}),
        id: rowIds.idAddress,
        mainCommonToponymID: rowIds.idCommonToponym,
        secondaryCommonToponymIDs: row.id_ban_toponymes_secondaires
          ? row.id_ban_toponymes_secondaires.split('|').map(canonicalBanUuid)
          : [],
        districtID: rowIds.idDistrict,
        mainCommonToponym: commonToponyms[rowIds.idCommonToponym as string] || {},
        districts: districts[rowIds.idDistrict as string] || {},
        labels: getterLabels('lieudit_complement_nom') || [],
        number: String(row.numero ?? '').trim() ? row.numero : null,
        suffix: row.suffixe,
        certified:
          row.certification_commune !== undefined &&
          [1, '1', 'oui', 'true', true].includes(row.certification_commune),
        positions: getItemPositions(addresses[rowIds.idAddress as string], row),
        meta: {
          ...addressInterop(row),
          ban: {
            source: row.source || '',
            sourcePosition: row.ban_source_source_position || '',
            hashIdFix: row.ban_enrich_hash_id_fix || '',
            ...targetKeys(row.ban_enrich_ban_target_keys_address),
            ...legacyFallbackInterop,
            ...legacyDeprecatedId(row.ban_enrich_legacy_deprecated_id_address),
            oldDistrict:
              row.ban_enrich_old_district_code && row.ban_enrich_old_district_name
                ? {
                    labels: [
                      {
                        isoCode: 'fra',
                        value: row.ban_enrich_old_district_name,
                      },
                    ],
                    code: row.ban_enrich_old_district_code,
                  }
                : addresses[rowIds.idAddress as string]?.meta?.ban?.oldDistrict || null,
          },
          dgfip: {
            cadastre: (row.cadastre_parcelles || row.cad_parcelles || null)?.split('|') || [],
            DEPRECATED_codeFantoir: row.ban_enrich_code_fantoir || '',
          },
          insee: {
            cog: cog || '',
            mainCog: row.ban_enrich_main_cog || '',
            mainId: row.id_ban_commune || '',
            isMain: row.ban_enrich_is_main_cog || '',
          },
          laPoste: getPostalMetadata(addresses[rowIds.idAddress]?.meta?.laPoste, row, structured),
        },
        legalityDate: row.date_der_maj || '',
        lastRecordDate: new Date().toISOString(), // Assuming last record date is now
      }
    }
  })

  if (structured) {
    for (const address of Object.values(addresses)) {
      const id = address.mainCommonToponymID
      if (typeof id === 'string' && commonToponyms[id])
        address.mainCommonToponym = commonToponyms[id]
    }
  }

  return {
    districts,
    commonToponyms,
    addresses,
  }
}

function getAdministrativeContext(row: BalRow) {
  const context = parseAdministrativeContextUpdate(row.ban_enrich_administrative_context)
  if (
    !row.id_ban_commune ||
    canonicalBanUuid(context.districtId) !== canonicalBanUuid(row.id_ban_commune) ||
    context.sourceCog !== row.commune_insee?.trim()
  ) {
    throw new Error('Administrative context belongs to another district')
  }
  return context
}
