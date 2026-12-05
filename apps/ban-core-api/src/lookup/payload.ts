import type { JsonObject, LookupKind } from '@ban/shared-lib'

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const stringArray = (value: unknown) => Array.isArray(value) && value.every(text)
const stringMap = (value: unknown) =>
  record(value) && Object.values(value).every((item) => typeof item === 'string')
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0
const point = (value: unknown) =>
  record(value) &&
  value.type === 'Point' &&
  Array.isArray(value.coordinates) &&
  value.coordinates.length === 2 &&
  value.coordinates.every(
    (coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate),
  )
const administrativeUnit = (value: unknown) => record(value) && text(value.code) && text(value.nom)
const commune = (value: unknown) =>
  record(value) &&
  text(value.id) &&
  text(value.code) &&
  text(value.nom) &&
  (value.departement === undefined || administrativeUnit(value.departement)) &&
  (value.region === undefined || administrativeUnit(value.region))
const summary = (value: unknown) =>
  record(value) &&
  text(value.id) &&
  text(value.banId) &&
  ['voie', 'lieu-dit'].includes(String(value.type)) &&
  text(value.idVoie) &&
  text(value.nomVoie)
const numberSummary = (value: unknown) =>
  record(value) &&
  text(value.id) &&
  text(value.banId) &&
  count(value.numero) &&
  typeof value.certifie === 'boolean' &&
  point(value.position)

/** Validate stored JSON; this never constructs, completes or recalculates a payload. */
export const isLookupPayload = (kind: LookupKind, payload: unknown): payload is JsonObject => {
  const pending: { value: unknown; leave?: boolean }[] = [{ value: payload }]
  const ancestors = new WeakSet<object>()
  while (pending.length) {
    const item = pending.pop()
    if (!item) return false
    const value = item.value
    if (value === null || typeof value === 'string' || typeof value === 'boolean') continue
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return false
      continue
    }
    if (
      !Array.isArray(value) &&
      (!record(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    )
      return false
    if (item.leave) {
      ancestors.delete(value)
      continue
    }
    if (ancestors.has(value)) return false
    ancestors.add(value)
    pending.push({ value, leave: true })
    for (const child of Object.values(value)) pending.push({ value: child })
  }
  if (!record(payload) || !text(payload.id) || !text(payload.banId)) return false
  if (kind === 'district')
    return (
      payload.type === 'commune' &&
      text(payload.codeCommune) &&
      text(payload.nomCommune) &&
      stringArray(payload.codesPostaux) &&
      ['nbNumeros', 'nbNumerosCertifies', 'nbVoies', 'nbLieuxDits'].every((name) =>
        count(payload[name]),
      ) &&
      (payload.population === undefined || count(payload.population)) &&
      text(payload.typeComposition) &&
      Array.isArray(payload.voies) &&
      payload.voies.every(summary)
    )
  if (!commune(payload.commune)) return false
  if (kind === 'toponym')
    return (
      ['voie', 'lieu-dit'].includes(String(payload.type)) &&
      text(payload.idVoie) &&
      text(payload.nomVoie) &&
      stringMap(payload.nomVoieAlt) &&
      Array.isArray(payload.numeros) &&
      payload.numeros.every(numberSummary) &&
      (payload.position === undefined || point(payload.position))
    )
  return (
    payload.type === 'numero' &&
    count(payload.numero) &&
    (payload.suffixe === null || typeof payload.suffixe === 'string') &&
    typeof payload.certifie === 'boolean' &&
    stringArray(payload.parcelles) &&
    stringArray(payload.sources) &&
    point(payload.position) &&
    text(payload.positionType) &&
    Array.isArray(payload.positions) &&
    payload.positions.length > 0 &&
    payload.positions.every(
      (position) => record(position) && point(position.position) && text(position.positionType),
    ) &&
    record(payload.voie) &&
    text(payload.voie.id) &&
    text(payload.voie.nomVoie) &&
    stringMap(payload.voie.nomVoieAlt) &&
    Array.isArray(payload.adressesOriginales) &&
    payload.adressesOriginales.length > 0
  )
}
