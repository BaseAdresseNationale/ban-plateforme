import { beautifyUppercased } from './string.js'

type Label = {
  isoCode: string
  value: string
}
type Labels = Label[]

export const getLabelsFromRow = (
  row: Record<string, unknown>,
  colName: string,
  defaultIsoCode: string,
) => {
  const label = row[colName]
  if (label && typeof label !== 'string') throw new TypeError('Expected a BAL label string')
  const labels: Labels =
    typeof label === 'string' && label
      ? [{ isoCode: defaultIsoCode, value: beautifyUppercased(label, defaultIsoCode) }]
      : []
  Object.entries(row).forEach(([key, value], _index: number) => {
    if (key.startsWith(`${colName}_`)) {
      if (typeof value !== 'string') throw new TypeError('Expected a BAL label string')
      const isoCode = key.replace(new RegExp(`^(${colName})_`, 'i'), '')
      labels.push({ isoCode, value: beautifyUppercased(value, isoCode) })
    }
  })
  return labels
}
