import type { JsonObject, LookupKind } from '@ban/shared-lib'
import { getBalObjectIds, hasCompleteBanIds } from '@ban/shared-lib'

import { getBanObjectsFromBalRows } from '../helper.js'
import type { AdministrativeContext, ReadyBal } from './contracts.js'
import { InvalidLookupInput, record } from './contracts.js'
import type { Point } from './geography.js'
import { bounds, bufferedBounds, centroid, coordinates, geography, round } from './geography.js'

export interface PreparedLookup {
  districtId: string
  kind: LookupKind
  banId: string
  legacyDeprecatedId: string
  payload: JsonObject
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const positionTypes: Record<string, string> = {
  entrance: 'entrée',
  building: 'bâtiment',
  'staircase identifier': 'cage d’escalier',
  'unit identifier': 'logement',
  'utility service': 'service technique',
  'postal delivery': 'délivrance postale',
  parcel: 'parcelle',
  segment: 'segment',
  other: 'autre',
}
const pick = (source: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  )
const json = (value: Record<string, unknown>, composedAt: Date): JsonObject =>
  JSON.parse(
    JSON.stringify(value, (key, item) =>
      key === 'lastRecordDate' ? composedAt.toISOString() : item,
    ),
  ) as JsonObject
const labels = (
  rows: Record<string, unknown>[],
  name: string,
): { main?: string; alt: Record<string, string> } => {
  const row = rows.at(-1)
  if (!row) throw new InvalidLookupInput('Missing object rows')
  const enriched = row[`ban_enrich_beautified_labels_${name}`]
  const source = Array.isArray(enriched)
    ? enriched.filter(record)
    : [
        { isoCode: 'fra', value: row[name] },
        ...Object.entries(row)
          .filter(([key]) => key.startsWith(`${name}_`))
          .map(([key, value]) => ({ isoCode: key.slice(name.length + 1), value })),
      ]
  const nonempty = source.filter((label) => typeof label.value === 'string' && label.value)
  const main = nonempty.find((label) => label.isoCode === 'fra') ?? nonempty[0]
  return {
    main: main?.value as string | undefined,
    alt: Object.fromEntries(
      nonempty
        .filter((label) => label !== main)
        .map((label) => [String(label.isoCode), String(label.value)]),
    ),
  }
}
const rowParcels = (row: Record<string, unknown>): string[] => {
  const raw = row.cadastre_parcelles ?? row.cad_parcelles
  return Array.isArray(raw)
    ? raw.map(String)
    : String(raw ?? '')
        .split('|')
        .filter(Boolean)
}
const historicalMeta = (rows: Record<string, unknown>[], toponym = false) => {
  let parcels: string[] = [],
    isLieuDit = false
  for (const row of rows) {
    const values = rowParcels(row),
      standalone = Number(row.numero) === 99999
    const hasBal = Boolean(
      row.commune_deleguee_insee ||
        row.commune_deleguee_nom ||
        (toponym
          ? standalone ||
            (typeof row.cle_interop === 'string' && row.cle_interop.split('_').length > 1)
          : row.cle_interop),
    )
    const hasCadastre = values.length > 0 && (!toponym || standalone)
    if (hasBal || hasCadastre) {
      parcels = hasCadastre ? values : []
      isLieuDit = standalone
    }
  }
  return { parcels, isLieuDit }
}
const legacyPositionType = (value: unknown): string => {
  const key = String(value ?? '')
  if (Object.hasOwn(positionTypes, key)) return positionTypes[key]
  return Object.values(positionTypes).includes(key) ? key : 'autre'
}
const legacyId = (rows: Record<string, unknown>[], kind: LookupKind) => {
  const ids = new Set(rows.map((row) => row[`ban_enrich_legacy_deprecated_id_${kind}`]))
  if (ids.size !== 1 || typeof [...ids][0] !== 'string' || ![...ids][0])
    throw new InvalidLookupInput('Missing or inconsistent deprecated legacy identifiers')
  return String([...ids][0])
}
const lastDate = (rows: Record<string, unknown>[]) => {
  const values = rows
    .map((row) => row.date_der_maj)
    .filter((value) => value !== undefined && value !== null && value !== '')
  if (
    values.some(
      (value) =>
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(`${value.slice(0, 10)}T00:00:00.000Z`).toISOString().slice(0, 10) !==
          value.slice(0, 10),
    )
  )
    throw new InvalidLookupInput('Invalid business date')
  const selected = rows.at(-1)?.date_der_maj
  return typeof selected === 'string' && selected ? selected.slice(0, 10) : undefined
}
const postal = (rows: Record<string, unknown>[]) => {
  const codes = new Set<string>(),
    routing: Record<string, string> = {}
  for (const row of rows) {
    const result = row.ban_enrich_postal
    if (
      !record(result) ||
      !['matched', 'not-found', 'ambiguous'].includes(String(result.status)) ||
      !Array.isArray(result.codes) ||
      !record(result.labels)
    )
      throw new InvalidLookupInput('Missing postal completion')
    for (const code of result.codes) {
      if (typeof code !== 'string' || !/^\d{5}$/.test(code))
        throw new InvalidLookupInput('Invalid postal code')
      codes.add(code)
      if (typeof result.labels[code] === 'string') routing[code] = result.labels[code]
    }
  }
  const sorted = [...codes].sort()
  return {
    codePostal: sorted.length ? sorted.join('|') : undefined,
    libelleAcheminement:
      sorted
        .map((code) => routing[code])
        .filter(Boolean)
        .join('|') || undefined,
    codes: sorted,
  }
}

/** Preparation only: every returned payload is complete and requires no API-side enrichment. */
export const prepareLookupDocuments = (
  bal: ReadyBal,
  admin: AdministrativeContext,
  composedAt: Date,
  withdrawn: ReadonlySet<string> = new Set(),
): PreparedLookup[] => {
  if (
    !hasCompleteBanIds(bal.rows) ||
    bal.rows.some(
      (row) =>
        ![row.id_ban_commune, row.id_ban_toponyme].every(
          (id) => typeof id === 'string' && uuid.test(id),
        ) ||
        (Number(row.numero) !== 99999 &&
          (typeof row.id_ban_adresse !== 'string' || !uuid.test(row.id_ban_adresse))),
    )
  )
    throw new InvalidLookupInput('BAN UUIDs are required for lookup publication')
  if (
    bal.rows.some(
      (row) =>
        (typeof row.numero !== 'number' && typeof row.numero !== 'string') ||
        row.numero === '' ||
        !Number.isSafeInteger(Number(row.numero)) ||
        Number(row.numero) < 0,
    )
  )
    throw new InvalidLookupInput('Invalid BAL number')
  if (
    bal.rows.some((row) =>
      ['ban_enrich_old_district_code', 'ban_enrich_old_district_name'].some(
        (key) => row[key] !== undefined && row[key] !== null && typeof row[key] !== 'string',
      ),
    )
  )
    throw new InvalidLookupInput('Invalid old-district completion')
  const districtIds = new Set(bal.rows.map((row) => row.id_ban_commune))
  const cogs = new Set(bal.rows.map((row) => row.commune_insee))
  if (
    districtIds.size !== 1 ||
    cogs.size !== 1 ||
    !districtIds.has(admin.districtId) ||
    !cogs.has(admin.context.code)
  )
    throw new InvalidLookupInput('Inconsistent administrative context')
  for (const key of ['idRevision', 'dateRevision'])
    if (bal.meta[key] !== undefined && bal.meta[key] !== null && typeof bal.meta[key] !== 'string')
      throw new InvalidLookupInput('Invalid BAL revision metadata')
  if (bal.meta.config !== undefined && bal.meta.config !== null && !record(bal.meta.config))
    throw new InvalidLookupInput('Invalid BAL configuration metadata')
  const cog = String(bal.rows[0].commune_insee),
    districtId = String(bal.rows[0].id_ban_commune)
  const objects = getBanObjectsFromBalRows(
    bal.rows.map((row) => ({ ...row, ban_enrich_administrative_context: admin })),
    'fra',
  )
  const byToponym = new Map<string, Record<string, unknown>[]>(),
    byAddress = new Map<string, Record<string, unknown>[]>()
  for (const row of bal.rows) {
    const ids = getBalObjectIds(row)
    if (!ids.idCommonToponym) throw new InvalidLookupInput('Missing toponym UUID')
    const topRows = byToponym.get(ids.idCommonToponym) ?? []
    topRows.push(row)
    byToponym.set(ids.idCommonToponym, topRows)
    if (ids.idAddress && !withdrawn.has(`address:${ids.idAddress}`)) {
      const addressRows = byAddress.get(ids.idAddress) ?? []
      addressRows.push(row)
      byAddress.set(ids.idAddress, addressRows)
    }
  }
  const commune = {
    id: cog,
    nom: admin.context.name,
    code: cog,
    ...(admin.context.department
      ? { departement: { nom: admin.context.department.name, code: admin.context.department.code } }
      : {}),
    ...(admin.context.region
      ? { region: { nom: admin.context.region.name, code: admin.context.region.code } }
      : {}),
  }
  const commonToponyms = new Map<string, Record<string, unknown>>()
  const addressDocs = new Map<string, Record<string, unknown>>()
  const firstPositions = new Map<string, Point>()
  for (const [id, rows] of byAddress) {
    const first = coordinates(rows[0]),
      other = rows.map((row) => coordinates(row))
    firstPositions.set(id, first)
    const row = rows.at(-1) ?? rows[0],
      toponymId = String(row.id_ban_toponyme)
    const name = labels(
        rows.filter((row) => Boolean(row.lieudit_complement_nom)).length
          ? rows.filter((row) => Boolean(row.lieudit_complement_nom))
          : rows,
        'lieudit_complement_nom',
      ),
      postalData = postal(rows)
    const old = rows.find(
      (item) => item.ban_enrich_old_district_code && item.ban_enrich_old_district_name,
    )
    const secondary = objects.addresses[id].secondaryCommonToponymIDs
    addressDocs.set(id, {
      id: legacyId(rows, 'address'),
      cleInterop: row.ban_enrich_retained_cle_interop,
      banId: id,
      banIdDistrict: districtId,
      banIdMainCommonToponym: toponymId,
      banIdSecondaryCommonToponyms: Array.isArray(secondary) && secondary.length ? secondary : null,
      idVoie: legacyId(byToponym.get(toponymId) ?? [], 'toponym'),
      codeCommune: cog,
      ...(old
        ? {
            codeAncienneCommune: old.ban_enrich_old_district_code,
            nomAncienneCommune: old.ban_enrich_old_district_name,
          }
        : {}),
      numero: Number(row.numero),
      suffixe: rows.filter((item) => item.suffixe).at(-1)?.suffixe || null,
      lieuDitComplementNom: name.main,
      lieuDitComplementNomAlt: name.alt,
      parcelles: historicalMeta(rows).parcels,
      positions: rows.map((item, index) => ({
        position: { type: 'Point', coordinates: other[index] },
        positionType: legacyPositionType(item.position),
      })),
      position: { type: 'Point', coordinates: first },
      positionType: legacyPositionType(rows[0].position),
      displayBBox: bufferedBounds([first], 10),
      ...geography(first),
      sources: ['bal'],
      sourcePosition: 'bal',
      dateMAJ: lastDate(rows),
      certifie: objects.addresses[id].certified,
      codePostal: postalData.codePostal,
      libelleAcheminement: postalData.libelleAcheminement,
      adressesOriginales: [objects.addresses[id]],
      withBanId: true,
    })
  }
  const addressesByToponym = new Map<string, Record<string, unknown>[]>()
  const addressesByComplement = new Map<string, Record<string, unknown>[]>()
  for (const address of addressDocs.values()) {
    const own = addressesByToponym.get(String(address.banIdMainCommonToponym)) ?? []
    own.push(address)
    addressesByToponym.set(String(address.banIdMainCommonToponym), own)
    if (typeof address.lieuDitComplementNom === 'string') {
      const group = addressesByComplement.get(address.lieuDitComplementNom) ?? []
      group.push(address)
      addressesByComplement.set(address.lieuDitComplementNom, group)
    }
  }
  const districtPoints = [...firstPositions.values()]
  for (const [id, rows] of byToponym) {
    const own = addressesByToponym.get(id) ?? []
    const samples = own.map(
      (address) =>
        firstPositions.get(String(address.banId)) ??
        coordinates(byAddress.get(String(address.banId))?.[0] ?? {}),
    )
    const explicit = rows
      .filter((row) => Number(row.numero) === 99999 && coordinates(row, true) !== undefined)
      .at(-1)
    const point = explicit ? coordinates(explicit) : centroid(samples)
    // Les centroïdes restent déjà dans l’emprise des adresses qui les composent.
    if (explicit && point && !withdrawn.has(`toponym:${id}`)) districtPoints.push(point)
    const name = labels(rows, 'voie_nom'),
      isLieuDit = historicalMeta(rows, true).isLieuDit
    const date = lastDate(rows),
      post = postal(rows)
    commonToponyms.set(id, {
      type: isLieuDit ? 'lieu-dit' : 'voie',
      idVoie: legacyId(rows, 'toponym'),
      banId: id,
      banIdDistrict: districtId,
      codeCommune: cog,
      nomVoie: name.main,
      nomVoieAlt: name.alt,
      ...(isLieuDit
        ? { source: 'bal', parcelles: historicalMeta(rows, true).parcels, dateMAJ: date }
        : {
            sourceNomVoie: 'bal',
            sources: ['bal'],
            nbNumeros: own.length,
            nbNumerosCertifies: own.filter((item) => item.certifie).length,
          }),
      ...(point ? { position: { type: 'Point', coordinates: point.map((n) => round(n)) } } : {}),
      displayBBox: bufferedBounds(
        samples.length ? samples : point ? [point] : [],
        samples.length ? 50 : 100,
      ),
      codePostal: post.codePostal,
      withBanId: true,
    })
  }
  const documents: PreparedLookup[] = []
  for (const [id, address] of addressDocs) {
    const voie = commonToponyms.get(String(address.banIdMainCommonToponym))
    if (!voie) throw new InvalidLookupInput('Missing parent toponym')
    const payload = {
      type: 'numero',
      ...address,
      voie: { id: voie.idVoie, ...pick(voie, ['idVoie', 'nomVoie', 'nomVoieAlt']) },
      commune,
      codeCommune: undefined,
      idVoie: undefined,
    }
    documents.push({
      districtId,
      kind: 'address',
      banId: id,
      legacyDeprecatedId: String(address.id),
      payload: json(payload, composedAt),
    })
  }
  // An address may still refer to a transferred parent. Keep its embedded
  // label, but remove the old direct lookup and the former district listing.
  for (const id of commonToponyms.keys()) {
    if (withdrawn.has(`toponym:${id}`)) commonToponyms.delete(id)
  }
  for (const [id, voie] of commonToponyms) {
    const isLieuDit = voie.type === 'lieu-dit'
    const numeros = [
      ...((isLieuDit
        ? addressesByComplement.get(String(voie.nomVoie))
        : addressesByToponym.get(id)) ?? []),
    ]
      .sort((a, b) => String(a.cleInterop).localeCompare(String(b.cleInterop)))
      .map((address) =>
        pick(address, [
          'numero',
          'suffixe',
          ...(isLieuDit ? ['idVoie'] : ['lieuDitComplementNom', 'lieuDitComplementNomAlt']),
          'parcelles',
          'sources',
          'position',
          'positionType',
          'sourcePosition',
          'certifie',
          'codePostal',
          'libelleAcheminement',
          'id',
          'banId',
          'dateMAJ',
        ]),
      )
    const payload = {
      id: voie.idVoie,
      ...pick(voie, [
        'type',
        'idVoie',
        'banId',
        'nomVoie',
        'nomVoieAlt',
        'sourceNomVoie',
        'sources',
        'source',
        'nbNumeros',
        'nbNumerosCertifies',
        'displayBBox',
        'dateMAJ',
        'position',
        'parcelles',
      ]),
      commune: { ...commune, banId: districtId },
      numeros,
    }
    documents.push({
      districtId,
      kind: 'toponym',
      banId: id,
      legacyDeprecatedId: String(voie.idVoie),
      payload: json(payload, composedAt),
    })
  }
  const voies = [...commonToponyms.values()]
  const district = {
    id: cog,
    type: 'commune',
    codeCommune: cog,
    banId: districtId,
    nomCommune: labels(bal.rows, 'commune_nom').main ?? admin.context.name,
    ...pick(commune, ['departement', 'region']),
    codesPostaux: admin.context.postalCodes ?? [],
    population: admin.context.population,
    typeCommune: admin.context.type,
    nbNumeros: addressDocs.size,
    nbNumerosCertifies: [...addressDocs.values()].filter((address) => address.certifie).length,
    nbVoies: voies.filter((voie) => voie.type === 'voie').length,
    nbLieuxDits: voies.filter((voie) => voie.type === 'lieu-dit').length,
    typeComposition: 'bal',
    displayBBox: bounds(districtPoints),
    idRevision: bal.meta.idRevision,
    dateRevision: bal.meta.dateRevision,
    composedAt: composedAt.toISOString(),
    config: bal.meta.config ?? {},
    withBanId: true,
    voies: voies.map((voie) => ({
      id: voie.idVoie,
      ...pick(voie, [
        'idVoie',
        'banId',
        'type',
        'nomVoie',
        'nomVoieAlt',
        'sourceNomVoie',
        'sources',
        'nbNumeros',
        'nbNumerosCertifies',
      ]),
    })),
  }
  documents.push({
    districtId,
    kind: 'district',
    banId: districtId,
    legacyDeprecatedId: legacyId(bal.rows, 'district'),
    payload: json(district, composedAt),
  })
  return documents
}
