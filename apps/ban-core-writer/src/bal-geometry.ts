import { balCoordinateSystem } from '@ban/shared-lib'

const numeric = (value: unknown) => {
  if ((typeof value !== 'string' && typeof value !== 'number') || value === '') {
    throw new Error('Missing BAL coordinate')
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error('Invalid BAL coordinate')
  return parsed
}

/** Preserve supplied precision in storage; rounding belongs to publication. */
export const balGeometry = (row: Record<string, unknown>) => {
  const supplied = (value: unknown) => value !== undefined && value !== null && value !== ''
  const projected = supplied(row.x) || supplied(row.y)
  const declared = row.ban_enrich_coordinate_system
  if (declared !== undefined && typeof declared !== 'string') {
    throw new Error('Invalid BAL coordinate reference')
  }
  return {
    type: 'Point',
    coordinates: [numeric(row.long), numeric(row.lat)],
    ...(projected
      ? {
          legalMapProjection: {
            ...balCoordinateSystem(String(row.commune_insee ?? ''), declared),
            coordinates: [numeric(row.x), numeric(row.y)],
          },
        }
      : {}),
  }
}
