export interface CoordinateSystem {
  system: string
  systemName: string
}

const systems: Record<string, string> = {
  'EPSG:2154': 'Lambert-93',
  'EPSG:9794': 'RGF93 v2b / Lambert-93',
  'EPSG:4326': 'WGS84',
  'EPSG:3163': 'RGNC91-93 / Lambert NC',
  'EPSG:10314': 'RGNC15 / Lambert NC15',
  'EPSG:5490': 'RGAF09 / UTM 20N',
  'EPSG:4559': 'RRAF91 / UTM 20N',
  'EPSG:2972': 'RGFG95 / UTM 22N',
  'EPSG:2975': 'RGR92 / UTM 40S',
  'EPSG:4467': 'RGSPM06 / UTM 21N',
  'EPSG:4471': 'RGM04 / UTM 38S',
  'EPSG:10674': 'RGM23 / UTM 38S',
  'EPSG:3296': 'RGPF / UTM 5S',
  'EPSG:3297': 'RGPF / UTM 6S',
  'EPSG:3298': 'RGPF / UTM 7S',
  'EPSG:3299': 'RGPF / UTM 8S',
  'EPSG:2988': 'MOP78 / UTM 1S',
  'EPSG:8903': 'RGWF96 / UTM 1S',
}

// BAL input conventions shared with the validator's @etalab/project-legal catalogue.
const overseas: Record<string, string> = {
  '971': 'EPSG:5490',
  '972': 'EPSG:5490',
  '973': 'EPSG:2972',
  '974': 'EPSG:2975',
  '975': 'EPSG:4467',
  '976': 'EPSG:4471',
  '977': 'EPSG:5490',
  '978': 'EPSG:5490',
}
const regional = [
  { prefix: '987', system: 'EPSG:3296', bounds: [-155, -24, -150, -9] },
  { prefix: '987', system: 'EPSG:3297', bounds: [-150, -29, -144, -13] },
  { prefix: '987', system: 'EPSG:3298', bounds: [-144, -29, -138, -7] },
  { prefix: '987', system: 'EPSG:3299', bounds: [-138, -25, -132, -18] },
  { prefix: '986', system: 'EPSG:2988', bounds: [-177, -14, -176, -13] },
]

/** Used by BAL ingestion and the two publication streams. No coordinate transformation. */
export const coordinateSystem = (value: string): CoordinateSystem => {
  if (typeof value !== 'string') throw new Error('Unrecognized coordinate reference system')
  const system = Object.keys(systems).find(
    (code) => code === value.toUpperCase() || systems[code] === value,
  )
  if (!system) throw new Error('Unrecognized coordinate reference system')
  return { system, systemName: systems[system] }
}

/** BAL convention when no explicit reference is supplied; never infer a datum upgrade. */
export const balCoordinateSystem = (
  cog: string,
  declared?: string,
  location?: readonly [number, number],
): CoordinateSystem => {
  if (declared) {
    const reference = coordinateSystem(declared)
    if (reference.system === 'EPSG:4326')
      throw new Error('Expected a projected coordinate reference')
    return reference
  }
  if (cog.startsWith('988')) return coordinateSystem('EPSG:3163')
  if (/^(?:[0-8][0-9]|9[0-6]|2[AB])[0-9]{3}$/.test(cog)) {
    return coordinateSystem('EPSG:2154')
  }
  const reference = overseas[cog.slice(0, 3)]
  if (reference) return coordinateSystem(reference)
  const selected =
    location &&
    regional.find(
      ({ prefix, bounds: [west, south, east, north] }) =>
        cog.startsWith(prefix) &&
        location[0] >= west &&
        location[0] <= east &&
        location[1] >= south &&
        location[1] <= north,
    )
  if (selected) return coordinateSystem(selected.system)
  // Require an explicit identifier outside the unambiguous supported BAL conventions.
  throw new Error('An explicit projected coordinate reference is required for this territory')
}
