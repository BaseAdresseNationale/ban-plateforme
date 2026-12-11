import type { RawEntity } from '../types.js'

export interface PublicationLabel {
  value: string
  isoCode: string
}

/** Preserve the first populated label and the original order of alternatives. */
export const objectLabels = (raw: RawEntity) => {
  const candidates = Array.isArray(raw.labels)
    ? raw.labels
    : [raw.label, ...(Array.isArray(raw.alternativeLabels) ? raw.alternativeLabels : [])]
  const labels = candidates.filter(
    (label): label is PublicationLabel =>
      label !== null &&
      typeof label === 'object' &&
      label.value !== undefined &&
      label.value !== null &&
      label.value !== '',
  )
  return { label: labels[0] ?? null, alternativeLabels: labels.slice(1) }
}
