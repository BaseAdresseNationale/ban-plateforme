import type { BalRow } from '@ban/rabbitmq'
import { canonicalBanUuid } from '@ban/shared-lib'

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

export const EMPTY_TOPONYM_BAL_IDENTIFIER = 99_999 // Valeur utilisée dans la BAL pour indiquer un toponyme sans numero.

export const isToponymWithoutAddress = (row: BalRow) => {
  const number = String(row.numero ?? '')
  // Détecter le préfixe conserve le comportement historique de parseInt sans base.
  return parseInt(number, /^\s*[+-]?0x/i.test(number) ? 16 : 10) === EMPTY_TOPONYM_BAL_IDENTIFIER
}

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

export const getBanObjectsFromBalRows = (
  rows: BalRow[],
  defaultIsoCode: string,
  isWithId: boolean = true,
) => {
  const addresses: Record<string, BalEntity> = {}
  const commonToponyms: Record<string, BalEntity> = {}
  const districts: Record<string, BalEntity> = {}

  const standardizeLabel = (label: string) => {
    const string_norm = label.normalize('NFD').replace(/\p{Diacritic}/gu, '') // Old method: .replace(/[\u0300-\u036f]/g, "");

    return string_norm.trim().toUpperCase().replace(/\s+/g, '_')
  }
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

    const rowIds: { idDistrict?: string; idCommonToponym?: string; idAddress?: string } = {}

    // Utilisation des IDs-BAN stables si disponibles, sinon
    // fallback sur des IDs instables générés à partir des données de la BAL
    if (isWithId) {
      if (row.id_ban_commune) rowIds.idDistrict = canonicalBanUuid(row.id_ban_commune)
      if (row.id_ban_toponyme) rowIds.idCommonToponym = canonicalBanUuid(row.id_ban_toponyme)
      if (row.id_ban_adresse && !isToponymWithoutAddress(row))
        rowIds.idAddress = canonicalBanUuid(row.id_ban_adresse)
    } else {
      // - District : Code INSEE
      if (cog) rowIds.idDistrict = `no-id-district--${cog}` // FIXME: Réccuperer l'ID-BAN de la commune ou générer un ID à partir du code INSEE
      // - CommonToponyme : [ID District (Without Prefix)] + Label dans un format standardisé (Latin-1, Majustule, Underscore en remplacement des espaces)
      if (getterLabels('voie_nom')[0]?.value)
        rowIds.idCommonToponym = `no-id-toponym--${
          rowIds.idDistrict?.split('--')[1]
        }--${standardizeLabel(getterLabels('voie_nom')[0].value)}`
      // - Adresse : [ID District (Without Prefix)] + [ID CommonToponym (Without Prefix)] + Numero+suffix
      const number = String(row.numero ?? '').trim()
      if ((number || row.id_ban_adresse) && !isToponymWithoutAddress(row))
        rowIds.idAddress = `no-id-address--${rowIds.idDistrict?.split('--')[1]}--${
          rowIds.idCommonToponym?.split('--')?.[2] || 'unknown'
        }--${number || `sans-numero-${row.id_ban_adresse}`}${row.suffixe ? `-${row.suffixe}` : ''}`
    }

    // TODO: Gérer les fusions profondes (plusieurs lignes pour une même entité) cf. oldDistrict

    // District // TODO: Ne plus composer les district à partir des données de la BAL, mais directement à partir de celle de la BDD PostgreSQL
    if (rowIds.idDistrict) {
      districts[rowIds.idDistrict] = {
        ...(districts?.[rowIds.idDistrict] || {}),
        id: rowIds.idDistrict,
        labels: getterLabels('commune_nom') || [],
        meta: {
          ban: {
            source: row.source || '',
            hashIdFix: row.ban_enrich_hash_id_fix || '',
            ...targetKeys(row.ban_enrich_ban_target_keys_district),
            ...legacyFallbackInterop,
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
            DEPRECATED_id: '???',
            DEPRECATED_groupId: row.slug || '',
            ...targetKeys(row.ban_enrich_ban_target_keys_toponym),
            ...legacyFallbackInterop,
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
          laPoste: {
            codePostal: row.ban_enrich_code_postal ? [row.ban_enrich_code_postal.split('|')] : [],
          },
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
          laPoste: {
            codePostal: row.ban_enrich_code_postal ? [row.ban_enrich_code_postal.split('|')] : [],
          },
        },
        legalityDate: row.date_der_maj || '',
        lastRecordDate: new Date().toISOString(), // Assuming last record date is now
      }
    }
  })

  return {
    districts,
    commonToponyms,
    addresses,
  }
}
