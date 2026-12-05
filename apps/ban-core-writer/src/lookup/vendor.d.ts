declare module '@etalab/project-legal' {
  const project: (coordinates: [number, number]) => [number, number] | null
  export default project
}
declare module '@mapbox/tilebelt' {
  export const pointToTileFraction: (
    lon: number,
    lat: number,
    zoom: number,
  ) => [number, number, number]
}
declare module 'proj4' {
  const projection: (
    from: string,
    to: string,
  ) => {
    forward: (coordinates: [number, number]) => [number, number]
    inverse: (coordinates: [number, number]) => [number, number]
  }
  export default projection
}
