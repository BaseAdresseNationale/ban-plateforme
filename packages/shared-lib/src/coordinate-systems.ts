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
}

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
export const balCoordinateSystem = (cog: string, declared?: string): CoordinateSystem => {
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
  // Overseas reference realizations can coexist. Require their explicit identifier.
  throw new Error('An explicit projected coordinate reference is required for this territory')
}
