import { defaultToleranceMeters } from './config.js'
import type { PostalInput, PostalSnapshot } from './lookup.js'

export interface PostalDatabase {
  query(sql: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export const communeQuery = `
SELECT EXISTS (SELECT 1 FROM postal.datanova) AS available,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'code', code, 'label', d."libelleAcheminementWithPostalCodes" -> code
    ) ORDER BY code)
    FROM postal.datanova d CROSS JOIN LATERAL unnest(d."postalCodes") AS code
    WHERE d."inseeCom" = $1
  ), '[]'::jsonb) AS matches
`

// Priorité à l’intérieur strict. La proximité se mesure sur le sphéroïde, y compris outre-mer.
export const pointQuery = `
WITH point AS (
  SELECT public.ST_SetSRID(public.ST_MakePoint(
    $2::double precision, $3::double precision
  ), 4326) AS wgs84
), areas AS NOT MATERIALIZED (
  SELECT "inseeCom", "postalCode", geometry FROM postal.postal_area
  WHERE $1::text IS NULL OR "inseeCom" = $1
), inside AS (
  SELECT a."inseeCom", a."postalCode" FROM areas a CROSS JOIN point p
  -- Le pôle Sud est une singularité de Lambert-93. Le repli géodésique reste applicable.
  WHERE public.ST_Contains(a.geometry, CASE WHEN $3::double precision > -90
    THEN public.ST_Transform(p.wgs84, 2154) END)
), candidates AS (
  SELECT * FROM inside
  UNION ALL
  SELECT a."inseeCom", a."postalCode" FROM areas a CROSS JOIN point p
  WHERE $4::double precision > 0 AND NOT EXISTS (SELECT 1 FROM inside)
    -- Neutraliser les écarts de reprojection au seuil, à la précision du micromètre.
    AND round(public.ST_Distance(public.ST_Transform(a.geometry, 4326)::public.geography,
      p.wgs84::public.geography)::numeric, 6) <= $4
), matches AS (
  SELECT DISTINCT a."postalCode" AS code,
    d."libelleAcheminementWithPostalCodes" -> a."postalCode" AS label
  FROM candidates a
  LEFT JOIN postal.datanova d ON d."inseeCom" = a."inseeCom"
    AND a."postalCode" = ANY (d."postalCodes")
)
SELECT (EXISTS (SELECT 1 FROM postal.datanova)
  AND EXISTS (SELECT 1 FROM postal.postal_area)
  AND NOT EXISTS (
    SELECT 1 FROM matches WHERE jsonb_typeof(label) IS DISTINCT FROM 'string'
      OR label #>> '{}' !~ '[^[:space:]]'
  )) AS available,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'label', label)
    ORDER BY code, label) FROM (SELECT * FROM matches ORDER BY code, label LIMIT 2) sample),
    '[]'::jsonb) AS matches
`

export function createPostalRepository(
  database: PostalDatabase,
  toleranceMeters = defaultToleranceMeters,
) {
  return async (input: PostalInput): Promise<PostalSnapshot> => {
    const { rows } = await database.query(
      input.position ? pointQuery : communeQuery,
      input.position
        ? [input.inseeCom ?? null, input.position.long, input.position.lat, toleranceMeters]
        : [input.inseeCom],
    )
    const row = rows[0]
    if (!row || typeof row.available !== 'boolean' || !Array.isArray(row.matches)) {
      throw new Error('Invalid postal reference response')
    }
    const matches = row.matches.map((match: unknown) => {
      if (
        !match ||
        typeof match !== 'object' ||
        !('code' in match) ||
        !('label' in match) ||
        typeof match.code !== 'string' ||
        match.code.length !== 5 ||
        !/^\d{5}$/.test(match.code) ||
        (match.label !== null && typeof match.label !== 'string')
      ) {
        throw new Error('Invalid postal reference response')
      }
      return { code: match.code, label: match.label }
    })
    return { available: row.available, matches }
  }
}
