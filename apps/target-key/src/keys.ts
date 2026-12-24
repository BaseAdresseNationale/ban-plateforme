import { createHash } from 'node:crypto'

import { normalize } from '@nivalis/normadresse'

import { maxBalMessageBytes } from '@ban/rabbitmq/pipeline'
import { hasCompleteBanIds } from '@ban/shared-lib'

import { InvalidTargetKeyInput } from './errors.js'
import type { LegacyDeprecatedRow } from './legacy-deprecated.js'
import { assignLegacyDeprecatedIds } from './legacy-deprecated.js'

export { InvalidTargetKeyInput }

export interface Road {
  key: string
  cog: string
  label: string
  toponymID?: string
}

export interface PreparedMessage {
  id: string
  inputHash: string
  original: Record<string, unknown>
  rows: Record<string, unknown>[]
  roads: Road[]
  rowKeys: string[]
  numbers: (number | undefined)[]
  standaloneToponyms: Map<string, Road | string>
}

export interface EnrichedRow extends LegacyDeprecatedRow {
  ban_enrich_deprecated_cle_interop?: string
  ban_enrich_retained_cle_interop?: string
  ban_enrich_ban_target_keys_address?: string[]
  ban_enrich_ban_target_keys_toponym: string[]
  ban_enrich_ban_target_keys_district: string[]
}

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cog = /^([0-9]{5}|2[ABab][0-9]{3})$/
const afnor = (v: string) => normalize(v).replace(/\s+/g, '-')
const toponymWithoutAddress = 99_999
const maxRoadLabelLength = 512
const maxInteropKeyLength = 512
const maxTargetKeyLength = 1_024
const maxCalculationBytes = 20_000_000

/** NFC, whitespace and case only: accents and punctuation remain significant. */
export const normalizeRoadLabel = (label: string): string =>
  label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()

const hashInput = (value: unknown) => {
  const hash = createHash('sha256')
  const ancestors = new Set<object>()
  let rowsBytes = 0
  let bytes = 0
  const emit = (part: string) => {
    bytes += Buffer.byteLength(part)
    if (bytes > maxBalMessageBytes) throw new InvalidTargetKeyInput('body')
    hash.update(part)
  }
  const visit = (v: unknown, depth = 0) => {
    if (depth > 12) throw new InvalidTargetKeyInput()
    if (typeof v === 'string') {
      if (Buffer.byteLength(v) > 1_000_000) throw new InvalidTargetKeyInput()
      emit(JSON.stringify(v))
    } else if (v === null || v === undefined) emit('null')
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
      emit(JSON.stringify(v))
    } else if (Array.isArray(v) || record(v)) {
      if (ancestors.has(v)) throw new InvalidTargetKeyInput()
      ancestors.add(v)
      if (Array.isArray(v)) {
        emit('[')
        v.forEach((item, i) => {
          if (i) emit(',')
          visit(item, depth + 1)
        })
        emit(']')
      } else {
        emit('{')
        Object.keys(v)
          .filter((k) => v[k] !== undefined)
          .sort()
          .forEach((key, i) => {
            if (i) emit(',')
            visit(key, depth + 1)
            emit(':')
            const start = bytes
            visit(v[key], depth + 1)
            if (depth === 0 && key === 'rows') rowsBytes = bytes - start
          })
        emit('}')
      }
      ancestors.delete(v)
    } else throw new InvalidTargetKeyInput()
  }
  visit(value)
  // L'empreinte porte sur le dépôt complet, même les colonnes hors calcul.
  return { inputHash: hash.digest('hex'), envelopeBytes: bytes - rowsBytes }
}

/** Syntactic BAL validation; no national COG/reference lookup. */
export const eligibleProvidedKey = (value: unknown, number?: number): value is string => {
  if (
    typeof value !== 'string' ||
    value.length > maxInteropKeyLength ||
    value !== value.toLowerCase() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuser explicitement les caractères de contrôle dans les données entrantes.
    /\s|[\u0000-\u001f\u007f]/u.test(value)
  )
    return false
  const parts = value.split('_')
  if (
    parts.length < 3 ||
    parts.some((part) => part === '') ||
    parts[0].length !== 5 ||
    !cog.test(parts[0]) ||
    !/^\d{5}$/.test(parts[2]) ||
    (number !== undefined && Number(parts[2]) !== number)
  )
    return false
  if (
    parts
      .slice(3)
      .some(
        (part) => !/^[\p{Ll}\p{M}\p{N}]+$/u.test(part) || part === 'quater' || part === 'quinquies',
      )
  )
    return false
  const roadCode = parts[1]
  if (roadCode.startsWith('x') || roadCode === '0000' || roadCode === 'xxxx') return false
  return (
    /^[a-z0-9]{4}$/.test(roadCode) ||
    /^[a-z0-9]{6}$/.test(roadCode) ||
    (roadCode.length === 36 && uuid.test(roadCode))
  )
}

export const decodeInput = (content: string | Buffer): unknown => {
  if (Buffer.byteLength(content) > maxBalMessageBytes) throw new InvalidTargetKeyInput('body')
  try {
    return JSON.parse(content.toString())
  } catch {
    throw new InvalidTargetKeyInput()
  }
}

export const prepareMessage = (content: unknown): PreparedMessage => {
  const input =
    typeof content === 'string' || Buffer.isBuffer(content) ? decodeInput(content) : content
  if (
    !record(input) ||
    typeof input.id !== 'string' ||
    /\s/u.test(input.id) ||
    !/^[\w.-]{1,128}$/.test(input.id) ||
    !Array.isArray(input.rows) ||
    input.rows.length === 0
  ) {
    throw new InvalidTargetKeyInput()
  }
  if (input.rows.length > 100_000) throw new InvalidTargetKeyInput('rows')
  const { inputHash, envelopeBytes } = hashInput(input)
  // Taille de l'enveloppe, des crochets et des virgules entre lignes.
  let calculationBytes = envelopeBytes + 2 + input.rows.length - 1
  const roads = new Map<string, Road>()
  const rowKeys: string[] = []
  const numbers: (number | undefined)[] = []
  const indices = new Set<number>()
  const labelsByUUID = new Map<string, string>()
  const standaloneToponyms = new Map<string, Road | string>()
  const withAddressKey = new Set<string>()
  for (const row of input.rows) {
    if (
      !record(row) ||
      typeof row.commune_insee !== 'string' ||
      row.commune_insee.length !== 5 ||
      !cog.test(row.commune_insee) ||
      typeof row.voie_nom !== 'string' ||
      row.voie_nom.length > maxRoadLabelLength ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuser explicitement les caractères de contrôle dans les données entrantes.
      /[\u0000-\u001f\u007f]/u.test(row.voie_nom) ||
      !Number.isSafeInteger(row.__balRowIndex) ||
      Number(row.__balRowIndex) < 0 ||
      indices.has(Number(row.__balRowIndex))
    )
      throw new InvalidTargetKeyInput()
    indices.add(Number(row.__balRowIndex))
    const hasNumber =
      row.numero !== undefined &&
      row.numero !== null &&
      (typeof row.numero !== 'string' || row.numero.trim() !== '')
    if (
      (hasNumber &&
        ((typeof row.numero !== 'number' && typeof row.numero !== 'string') ||
          /\s/u.test(String(row.numero)) ||
          !/^\d+$/.test(String(row.numero)) ||
          !Number.isSafeInteger(Number(row.numero)) ||
          Number(row.numero) > toponymWithoutAddress)) ||
      (row.suffixe !== undefined &&
        (typeof row.suffixe !== 'string' ||
          row.suffixe.length > 255 ||
          // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuser explicitement les caractères de contrôle dans les données entrantes.
          /[\u0000-\u001f\u007f]/u.test(row.suffixe))) ||
      (row.cle_interop !== undefined &&
        (typeof row.cle_interop !== 'string' || row.cle_interop.length > maxInteropKeyLength))
    ) {
      throw new InvalidTargetKeyInput()
    }
    const number = hasNumber ? Number(row.numero) : undefined
    for (const key of ['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse']) {
      if (key === 'id_ban_adresse' && number === toponymWithoutAddress) continue
      const value = row[key]
      if (
        value !== undefined &&
        value !== '' &&
        (typeof value !== 'string' || value.length !== 36 || !uuid.test(value))
      ) {
        throw new InvalidTargetKeyInput()
      }
    }
    // Compter les valeurs utiles dans un ordre fixe, sans recopier la BAL.
    calculationBytes += Buffer.byteLength(
      JSON.stringify([
        row.__balRowIndex,
        row.commune_insee,
        row.voie_nom,
        row.numero,
        row.id_ban_commune,
        row.id_ban_toponyme,
        number === toponymWithoutAddress ? undefined : row.id_ban_adresse,
        row.suffixe,
        row.cle_interop,
        hasNumber ? undefined : row.lieudit_complement_nom,
      ]),
    )
    if (calculationBytes > maxCalculationBytes) throw new InvalidTargetKeyInput('calculation')
    const scope = row.commune_insee.toUpperCase()
    const label = normalizeRoadLabel(row.voie_nom)
    const toponymID =
      typeof row.id_ban_toponyme === 'string' && row.id_ban_toponyme
        ? row.id_ban_toponyme.toLowerCase()
        : undefined
    const key = JSON.stringify([scope, toponymID ?? null, label])
    const interop = row.cle_interop
    const provided = eligibleProvidedKey(interop, number)
    const needsCode = number !== undefined && number !== toponymWithoutAddress && !provided
    if (toponymID) {
      if (number === toponymWithoutAddress) {
        const previous = standaloneToponyms.get(toponymID)
        if (typeof previous !== 'string' && provided) {
          standaloneToponyms.set(toponymID, interop.split('_').slice(0, 2).join('_'))
        } else if (!previous) {
          standaloneToponyms.set(toponymID, { key, cog: scope, label, toponymID })
        }
      } else if (number !== undefined || provided) {
        withAddressKey.add(toponymID)
      }
    }
    if (!label || (needsCode && [...label].length > maxRoadLabelLength)) {
      throw new InvalidTargetKeyInput()
    }
    if (toponymID && needsCode) {
      const bindingKey = JSON.stringify([scope, toponymID])
      if (labelsByUUID.has(bindingKey) && labelsByUUID.get(bindingKey) !== label) {
        throw new InvalidTargetKeyInput()
      }
      labelsByUUID.set(bindingKey, label)
    }
    if (needsCode) {
      roads.set(key, { key, cog: scope, label, ...(toponymID ? { toponymID } : {}) })
    }
    rowKeys.push(key)
    numbers.push(number)
  }
  const rows = input.rows as Record<string, unknown>[]
  // Seul un lieu-dit isolé avec UUID nécessite une voie pour le lookup.
  if (standaloneToponyms.size && !hasCompleteBanIds(rows)) standaloneToponyms.clear()
  for (const [toponymID, candidate] of standaloneToponyms) {
    if (withAddressKey.has(toponymID)) {
      standaloneToponyms.delete(toponymID)
    } else if (typeof candidate !== 'string') {
      if ([...candidate.label].length > maxRoadLabelLength) throw new InvalidTargetKeyInput()
      roads.set(candidate.key, candidate)
    }
  }
  return {
    id: input.id,
    inputHash,
    original: input,
    rows,
    standaloneToponyms,
    roads: [...roads.values()],
    rowKeys,
    numbers,
  }
}

export const enrichMessage = (input: PreparedMessage, codes: Record<string, string>) => {
  const selectedByAddress = new Map<string, string | undefined>()
  const rows = input.rows.map((row, index): EnrichedRow => {
    const code = codes[input.rowKeys[index]]
    const number = input.numbers[index]
    const toponymOnly = number === toponymWithoutAddress
    const provided = !toponymOnly && eligibleProvidedKey(row.cle_interop, number)
    if (
      !toponymOnly &&
      number !== undefined &&
      !provided &&
      (typeof code !== 'string' || !/^[a-zA-Z0-9]{1,32}$/.test(code))
    ) {
      throw new InvalidTargetKeyInput()
    }
    const district = String(row.commune_insee)
    const toponym = afnor(String(row.voie_nom)) || 'TOPONYM'
    const toponymKey = `${district}~${toponym}`
    let addressKey: string | undefined
    if (!toponymOnly) {
      const suffix = row.suffixe ? `.${afnor(String(row.suffixe))}` : ''
      const address =
        number === undefined && row.lieudit_complement_nom
          ? afnor(String(row.lieudit_complement_nom))
          : `${number === undefined ? 'ADDRESS' : row.numero}${suffix}`
      addressKey = `${toponymKey}~${address}`
    }
    if (
      toponymKey.length > maxTargetKeyLength ||
      (addressKey && addressKey.length > maxTargetKeyLength)
    ) {
      throw new InvalidTargetKeyInput()
    }
    const interopSuffix = row.suffixe ? `_${row.suffixe}` : ''
    const computed =
      toponymOnly || provided || number === undefined
        ? undefined
        : `${String(row.commune_insee).toUpperCase()}_${code}_${String(number).padStart(5, '0')}${interopSuffix}`.toLowerCase()
    if (computed !== undefined && computed.length > maxInteropKeyLength) {
      throw new InvalidTargetKeyInput()
    }
    const selected = computed ?? (provided ? String(row.cle_interop) : undefined)
    if (!toponymOnly && row.id_ban_adresse) {
      const identity = String(row.id_ban_adresse).toLowerCase()
      if (selectedByAddress.has(identity) && selectedByAddress.get(identity) !== selected) {
        throw new InvalidTargetKeyInput()
      }
      selectedByAddress.set(identity, selected)
    }
    const source = { ...row }
    delete source.ban_enrich_deprecated_cle_interop
    delete source.ban_enrich_retained_cle_interop
    delete source.ban_enrich_ban_target_keys_address
    return {
      ...source,
      ...(computed === undefined ? {} : { ban_enrich_deprecated_cle_interop: computed }),
      ...(selected === undefined ? {} : { ban_enrich_retained_cle_interop: selected }),
      ...(addressKey === undefined ? {} : { ban_enrich_ban_target_keys_address: [addressKey] }),
      ban_enrich_ban_target_keys_toponym: [toponymKey],
      ban_enrich_ban_target_keys_district: [`${district}`],
    }
  })
  const aliases = new Map<string, string>()
  for (const [id, candidate] of input.standaloneToponyms) {
    if (typeof candidate === 'string') {
      aliases.set(id, candidate)
    } else {
      const code = codes[candidate.key]
      if (typeof code !== 'string' || !/^[a-zA-Z0-9]{1,32}$/.test(code))
        throw new InvalidTargetKeyInput()
      aliases.set(id, `${candidate.cog}_${code}`.toLowerCase())
    }
  }
  return { ...input.original, rows: assignLegacyDeprecatedIds(rows, undefined, aliases) }
}
