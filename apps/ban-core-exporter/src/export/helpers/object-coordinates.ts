import { coordinateSystem } from '@ban/shared-lib'

import type { RawEntity } from '../types.js'

const record = (value: unknown): RawEntity =>
  value !== null && typeof value === 'object' ? (value as RawEntity) : {}

const positionTypes: Record<string, string> = {
  entrée: 'entrance',
  bâtiment: 'building',
  'cage d’escalier': 'staircase identifier',
  logement: 'unit identifier',
  'service technique': 'utility service',
  'délivrance postale': 'postal delivery',
  parcelle: 'parcel',
  autre: 'other',
}

export const objectPositionType = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') throw new Error('Missing position type')
  return positionTypes[value] ?? value
}

const number = (value: unknown): number => {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    throw new Error('Missing coordinate value')
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error('Invalid coordinate value')
  return parsed
}

const coordinate = (system: string, values: unknown[]) => {
  if (values.length !== 2) throw new Error('Expected two coordinate values')
  const reference = coordinateSystem(system)
  const x = number(values[0])
  const y = number(values[1])
  const geographic = reference.system === 'EPSG:4326'
  if (geographic && (Math.abs(x) > 180 || Math.abs(y) > 90)) {
    throw new Error('WGS84 coordinates are out of range')
  }
  const precision = geographic ? 7 : 2
  return { ...reference, x: Number(x.toFixed(precision)), y: Number(y.toFixed(precision)) }
}

/** WGS84 first, followed by supplied projections. Does not invent or transform coordinates. */
export const objectCoordinates = (value: unknown) => {
  if (value === null || value === undefined) return null
  const geometry = record(value)
  if (Array.isArray(value)) {
    const coordinates = value.map((item) => {
      const current = record(item)
      return coordinate(current.system, [current.x, current.y])
    })
    if (coordinates[0]?.system !== 'EPSG:4326') throw new Error('WGS84 must be first')
    if (new Set(coordinates.map((item) => item.system)).size !== coordinates.length) {
      throw new Error('Duplicate coordinate reference system')
    }
    return coordinates
  }
  if (geometry.type !== 'Point' || !Array.isArray(geometry.coordinates)) {
    throw new Error('Expected a Point geometry')
  }
  const coordinates = [coordinate('EPSG:4326', geometry.coordinates)]
  const projected = record(geometry.legalMapProjection)
  if (Array.isArray(projected.coordinates)) {
    const values = projected.coordinates
    if (values.some((item) => item !== undefined && item !== null && item !== '')) {
      const projection = coordinate(projected.system, values)
      if (projection.system === 'EPSG:4326')
        throw new Error('Duplicate coordinate reference system')
      coordinates.push(projection)
    }
  }
  return coordinates
}

export const objectPositions = (value: unknown) =>
  Array.isArray(value)
    ? value.map((item) => {
        const position = record(item)
        const coordinates = objectCoordinates(position.coordinates ?? position.geometry)
        if (coordinates === null) throw new Error('An address position requires coordinates')
        return { type: objectPositionType(position.type), coordinates }
      })
    : []
