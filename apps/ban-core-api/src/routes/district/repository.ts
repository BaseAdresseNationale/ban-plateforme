export interface DistrictSql {
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export interface PublicDistrict {
  id: string
  labels: unknown
  updateDate: Date | string
  meta: unknown
  isActive: boolean
  lastRecordDate?: Date | string | null
}

export interface DistrictReadRepository {
  findById(id: string): Promise<PublicDistrict | undefined>
  findByCog(cog: string): Promise<PublicDistrict[]>
}

const projection = `d.id, d.labels, d."updateDate", d.meta, d."isActive",
  d.range_validity IS NOT NULL AND NOT isempty(d.range_validity) AS "hasRangeValidity",
  lower(d.range_validity) AS "lastRecordDate"`

export const districtByIdQuery = `SELECT ${projection}
FROM ban.district d WHERE d.id = $1::uuid`

export const districtsByCogQuery = `SELECT ${projection}
FROM ban.district d
WHERE d.meta #>> '{insee,cog}' = $1 OR d.meta #>> '{insee,mainCog}' = $1
ORDER BY d."isActive" DESC, (d.meta #>> '{insee,isMain}')::boolean DESC,
  d.labels[1] #>> '{value}' ASC`

const publicDistrict = (row: Record<string, unknown>): PublicDistrict => {
  const district: PublicDistrict = {
    id: row.id as string,
    labels: row.labels,
    updateDate: row.updateDate as Date | string,
    meta: row.meta,
    isActive: row.isActive as boolean,
  }
  if (row.hasRangeValidity) {
    district.lastRecordDate = row.lastRecordDate as Date | string | null
  }
  return district
}

export function createDistrictReadRepository(sql: DistrictSql): DistrictReadRepository {
  return {
    async findById(id) {
      const { rows } = await sql.query(districtByIdQuery, [id])
      return rows[0] ? publicDistrict(rows[0]) : undefined
    },
    async findByCog(cog) {
      const { rows } = await sql.query(districtsByCogQuery, [cog])
      return rows.map(publicDistrict)
    },
  }
}
