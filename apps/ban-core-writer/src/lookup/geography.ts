import projectLegal from '@etalab/project-legal'
import { pointToTileFraction } from '@mapbox/tilebelt'
import proj4 from 'proj4'

import { InvalidLookupInput } from './contracts.js'

export type Point = [number, number]
const lambert = proj4(
  'EPSG:4326',
  '+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
)
export const round = (value: number, precision = 6) => Number(value.toFixed(precision))
export function coordinates(row: Record<string, unknown>, optional?: false): Point
export function coordinates(row: Record<string, unknown>, optional: true): Point | undefined
export function coordinates(row: Record<string, unknown>, optional = false): Point | undefined {
  const values = [row.long, row.lat]
  if (
    optional &&
    values.every(
      (value) =>
        value === undefined || value === null || (typeof value === 'string' && !value.trim()),
    )
  )
    return
  if (
    values.some(
      (value) =>
        (typeof value !== 'string' && typeof value !== 'number') ||
        (typeof value === 'string' && !value.trim()),
    )
  )
    throw new InvalidLookupInput('Missing coordinates')
  const [lon, lat] = values.map(Number)
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) >= 90)
    throw new InvalidLookupInput('Invalid coordinates')
  return [lon, lat]
}
export const bounds = (points: Point[]): number[] | undefined =>
  points.length
    ? [
        Math.min(...points.map((p) => p[0])),
        Math.min(...points.map((p) => p[1])),
        Math.max(...points.map((p) => p[0])),
        Math.max(...points.map((p) => p[1])),
      ].map((n) => round(n, 4))
    : undefined
export const centroid = (points: Point[]): Point | undefined =>
  points.length
    ? [
        points.reduce((sum, p) => sum + p[0], 0) / points.length,
        points.reduce((sum, p) => sum + p[1], 0) / points.length,
      ]
    : undefined
export interface LookupGeography {
  lon?: number
  lat?: number
  x?: number
  y?: number
  tiles?: string[]
}
export const geography = (point: Point | undefined, minZoom = 12): LookupGeography => {
  if (!point) return {}
  const [lon, lat] = point.map((n) => round(n)) as Point
  const projected = projectLegal([lon, lat])
  const tiles: string[] = []
  const neighbors: string[] = []
  for (let zoom = minZoom; zoom <= 14; zoom++) {
    const [xf, yf, z] = pointToTileFraction(lon, lat, zoom)
    const x = Math.floor(xf),
      y = Math.floor(yf)
    tiles.push(`${z}/${x}/${y}`)
    const overX = Math.ceil(xf) - xf < 1 / (2 * 4096)
    const overY = Math.ceil(yf) - yf < 1 / (2 * 4096)
    if (overX || overY) neighbors.push(`${z}/${overX ? x + 1 : x}/${overY ? y + 1 : y}`)
  }
  return {
    lon,
    lat,
    ...(projected ? { x: round(projected[0], 2), y: round(projected[1], 2) } : {}),
    tiles: [...tiles, ...neighbors],
  }
}
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0]
/** Historical ST_Envelope -> EPSG:2154 -> square/mitre buffer -> WGS84 bounds. */
export const bufferedBounds = (points: Point[], distance: number): number[] | undefined => {
  if (!points.length) return
  const west = Math.min(...points.map((p) => p[0])),
    east = Math.max(...points.map((p) => p[0]))
  const south = Math.min(...points.map((p) => p[1])),
    north = Math.max(...points.map((p) => p[1]))
  let polygon: Point[]
  if (west === east || south === north) {
    const a = lambert.forward([west, south]),
      b = lambert.forward([east, north])
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const u: Point = length ? [(b[0] - a[0]) / length, (b[1] - a[1]) / length] : [1, 0]
    const v: Point = [-u[1], u[0]]
    polygon = [
      [-1, -1],
      [-1, 1],
      [1, 1],
      [1, -1],
    ].map(([along, side]) => {
      const base = along < 0 ? a : b
      return [
        base[0] + distance * (along * u[0] + side * v[0]),
        base[1] + distance * (along * u[1] + side * v[1]),
      ]
    })
  } else {
    const corners = (
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
      ] as Point[]
    ).map((p) => lambert.forward(p))
    const edges = corners.map((a, i) => {
      const b = corners[(i + 1) % 4],
        dx = b[0] - a[0],
        dy = b[1] - a[1],
        length = Math.hypot(dx, dy)
      return {
        point: [a[0] + (distance * dy) / length, a[1] - (distance * dx) / length] as Point,
        direction: [dx, dy] as Point,
      }
    })
    polygon = edges.map((line, i) => {
      const previous = edges[(i + 3) % 4],
        delta: Point = [line.point[0] - previous.point[0], line.point[1] - previous.point[1]]
      const scale = cross(delta, line.direction) / cross(previous.direction, line.direction)
      return [
        previous.point[0] + scale * previous.direction[0],
        previous.point[1] + scale * previous.direction[1],
      ]
    })
  }
  const result = bounds(polygon.map((point) => lambert.inverse(point)))
  if (result?.some((n) => !Number.isFinite(n)))
    throw new InvalidLookupInput('Invalid projected bounds')
  return result
}
