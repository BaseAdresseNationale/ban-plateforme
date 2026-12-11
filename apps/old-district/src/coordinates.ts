import type { BalRow } from '@ban/rabbitmq'

/** Convert CSV coordinates before passing them to the numeric gazetteer API. */
export const getCoordinates = (row: Pick<BalRow, 'long' | 'lat'>) => {
  // Preserve the pipeline's existing distinction between absent cells and CSV "0".
  if (!row.long || !row.lat) return null
  if (
    (typeof row.long === 'string' && row.long.trim() === '') ||
    (typeof row.lat === 'string' && row.lat.trim() === '')
  )
    throw new TypeError('Invalid BAL coordinates')
  const lon = Number(row.long)
  const lat = Number(row.lat)
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new TypeError('Invalid BAL coordinates')
  return { lon, lat }
}
