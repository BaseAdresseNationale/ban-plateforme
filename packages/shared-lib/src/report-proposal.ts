import type { Entity } from './change-reports.js'

/** Projects a proposal without mutating its input or unrelated BAN fields. */
export const applyReportChanges = (
  current: Entity | null,
  changes: Entity,
  positionMode?: 'main' | 'all' | null,
): Entity => {
  const result: Entity = structuredClone(current ?? {})
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'labelChanges') {
      const labels = Array.isArray(result.labels)
        ? result.labels.filter(
            (entry): entry is { isoCode: string; value: string } =>
              entry !== null &&
              typeof entry === 'object' &&
              typeof entry.isoCode === 'string' &&
              typeof entry.value === 'string',
          )
        : []
      const byLanguage = new Map(labels.map((entry) => [entry.isoCode, entry.value]))
      for (const [language, text] of Object.entries(value as Record<string, string | null>)) {
        if (text === null) byLanguage.delete(language)
        else byLanguage.set(language, text)
      }
      result.labels = [...byLanguage].map(([isoCode, text]) => ({ isoCode, value: text }))
    } else if (key === 'positions' && positionMode === 'main') {
      const previous = Array.isArray(result.positions) ? result.positions : []
      result.positions = [...structuredClone(value as unknown[]), ...previous.slice(1)]
    } else if (value === null && key !== 'geometry') {
      delete result[key]
    } else {
      result[key] = structuredClone(value)
    }
  }
  return result
}

/** Sorted object keys only; arrays retain their semantic order and duplicates. */
export const canonicalReportJson = (value: unknown): string => {
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(normalize)
    if (entry !== null && typeof entry === 'object') {
      return Object.fromEntries(
        Object.entries(entry)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, child]) => [key, normalize(child)]),
      )
    }
    return entry
  }
  return JSON.stringify(normalize(value))
}
