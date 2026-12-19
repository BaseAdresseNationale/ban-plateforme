export const types = ['address', 'toponym', 'district']
export const operations = ['create', 'update', 'disable']

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    )
  }
  return value
}

export function comparison(base, proposal) {
  const keys = [...new Set([...Object.keys(base || {}), ...Object.keys(proposal || {})])]
  return keys.map((key) => ({
    key,
    before: base?.[key],
    after: proposal?.[key],
    changed: JSON.stringify(canonical(base?.[key])) !== JSON.stringify(canonical(proposal?.[key])),
  }))
}

export function displayValue(value) {
  if (value === undefined) return 'Non renseigné'
  if (value === null) return 'Aucune valeur'
  if (value === true) return 'Oui'
  if (value === false) return 'Non'
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}

export function operationTotal(counts, operation) {
  return types.reduce((total, type) => total + counts[type][operation], 0)
}
