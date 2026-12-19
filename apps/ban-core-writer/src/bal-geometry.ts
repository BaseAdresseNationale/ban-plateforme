import { balCoordinateSystem } from '@ban/shared-lib'

const numeric = (value: unknown) => {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    throw new Error('Missing BAL coordinate')
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error('Invalid BAL coordinate')
  return parsed
}

interface BalGeometry {
  type: 'Point'
  coordinates: [number, number] | [undefined, undefined]
  legalMapProjection?: ReturnType<typeof balCoordinateSystem> & { coordinates: [number, number] }
}

/** Preserve supplied precision in storage; rounding belongs to publication. */
export const balGeometry = (row: Record<string, unknown>): BalGeometry => {
  const supplied = (value: unknown) => value !== undefined && value !== null && value !== ''
  const projected = supplied(row.x) || supplied(row.y)
  if (!projected && !supplied(row.long) && !supplied(row.lat)) {
    return {
      type: 'Point',
      coordinates: [undefined, undefined],
    }
  }
  const declared = row.ban_enrich_coordinate_system
  if (declared !== undefined && typeof declared !== 'string') {
    throw new Error('Invalid BAL coordinate reference')
  }
  const coordinates: [number, number] = [numeric(row.long), numeric(row.lat)]
  return {
    type: 'Point',
    coordinates,
    ...(projected
      ? {
          legalMapProjection: {
            ...balCoordinateSystem(String(row.commune_insee ?? ''), declared, coordinates),
            coordinates: [numeric(row.x), numeric(row.y)],
          },
        }
      : {}),
  }
}
