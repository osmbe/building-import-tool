import { queryGrb, queryOsm } from '~/server/utils/db'
import { CANDIDATE_COLUMNS, CANDIDATE_SOURCES, CANDIDATE_VIEWS } from '~/utils/candidates'
import { type OsmSourceOidnInput, collectOsmSourceRefs } from '~/utils/osmSourceOidn'
import { type OverpassBuildings, OverpassError, fetchOverpassBuildings } from '~/server/utils/overpass'
import { z } from 'zod'
import { GRB_BUILDING_TYPES } from '~/utils/candidatesGrb'

export type DifferenceResponse = GeoJSON.FeatureCollection & {
  stats: {
    bounds: [number, number, number, number]
    dataSource: string
    matchMode: string
    total: number
    totalSource: number
    totalOsm: number
    unmatched?: number
  }
}

async function source(bounds: [number, number, number, number]): Promise<{ sourceRefs: string[] }> {
  const osm = await queryOsm(
    `SELECT DISTINCT
      tags->>'source:geometry:oidn' AS oidn,
      tags->>'source:geometry:ref' AS ref,
      tags->>'source:geometry:entity' AS entity
    FROM osm.osm_buildings
    WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
      AND ST_Intersects(geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))
      AND (tags ? 'source:geometry:oidn' OR tags ? 'source:geometry:ref')`,
    bounds
  )
  return { sourceRefs: collectOsmSourceRefs(osm as OsmSourceOidnInput[]) }
}

async function geometry(
  bounds: [number, number, number, number]
): Promise<{ osmGeometries: string | null; totalOsm: number }> {
  const osm = await queryOsm(
    `SELECT ST_AsGeoJSON(ST_Collect(COALESCE(ST_Transform(geom_mercator, 4326), geom))) AS geom_collection,
      COUNT(*) AS total_osm
    FROM osm.osm_buildings
    WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
      AND ST_Intersects(geom, ST_MakeEnvelope($1, $2, $3, $4, 4326))`,
    bounds
  )

  return {
    osmGeometries: osm[0]?.geom_collection ?? null,
    totalOsm: Number(osm[0]?.total_osm ?? 0)
  }
}

const requestSchema = z
  .object({
    bounds: z.array(z.number()).length(4),
    dataSource: z.enum(CANDIDATE_SOURCES),
    geometryThreshold: z.number().min(0.3).max(0.95).optional(),
    matchMode: z.enum(['geometry', 'source', 'both']),
    useOverpass: z.boolean().optional().default(false)
  })
  .superRefine(({ dataSource, geometryThreshold, matchMode }, ctx) => {
    if (dataSource !== 'grb' && matchMode !== 'geometry')
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid input: only available for GRB',
        path: ['matchMode']
      })
    if ((matchMode === 'geometry' || matchMode === 'both') && typeof geometryThreshold === 'undefined')
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid input: geometryThreshold is required for geometry match mode',
        path: ['geometryThreshold']
      })
    if (matchMode === 'source' && typeof geometryThreshold !== 'undefined')
      ctx.addIssue({
        code: 'custom',
        message: 'Invalid input: geometryThreshold should not be provided for source match mode',
        path: ['geometryThreshold']
      })
  })

// Match modes:
// - geometry: a candidate is matched by an OSM building that covers at least geometryThreshold of the candidate
//   And of which the candidate covers at least as much (both directions, in EPSG:3857);
// - source (GRB only): matched by an OSM building in view that references it (source:geometry:ref "Gbg/123");
// - both: a candidate must be unmatched in both ways.
export default defineEventHandler(async (event): Promise<DifferenceResponse | undefined> => {
  try {
    const result = await readValidatedBody(event, (body) => requestSchema.safeParse(body))

    if (!result.success) {
      sendError(
        event,
        createError({
          statusCode: 422,
          statusMessage: `Invalid request:\r\n${result.error.issues.map((issue) => `- ${issue.path.join('.')}: ${issue.message}`).join('\r\n')}`
        })
      )
      return
    }

    const { bounds, matchMode, dataSource, geometryThreshold, useOverpass } = result.data
    const [minX, minY, maxX, maxY] = bounds as [number, number, number, number]

    // OSM outlines in view, as one EPSG:3857 collection, for geometry matching. Fetched from osmbe directly
    // (no FDW) and passed to the be2osm query as GeoJSON.
    let osmGeometries: string | null = null
    let totalOsm = 0
    let sourceRefs: string[] = []

    const overpass: OverpassBuildings | null = useOverpass
      ? await fetchOverpassBuildings([minX, minY, maxX, maxY])
      : null

    switch (matchMode) {
      case 'geometry':
        if (overpass === null) {
          const geometryResult = await geometry([minX, minY, maxX, maxY])
          osmGeometries = geometryResult.osmGeometries
          totalOsm = geometryResult.totalOsm
        } else {
          osmGeometries = overpass.geomCollection
          totalOsm = overpass.totalOsm
        }
        break
      case 'source':
        if (overpass === null) {
          const sourceResult = await source([minX, minY, maxX, maxY])
          sourceRefs = sourceResult.sourceRefs
        } else {
          sourceRefs = overpass.sourceRefs
        }
        totalOsm = sourceRefs.length
        break
      case 'both':
        if (overpass === null) {
          const geometryResult = await geometry([minX, minY, maxX, maxY])
          osmGeometries = geometryResult.osmGeometries
          totalOsm = geometryResult.totalOsm
          const sourceResult = await source([minX, minY, maxX, maxY])
          sourceRefs = sourceResult.sourceRefs
        } else {
          osmGeometries = overpass.geomCollection
          totalOsm = overpass.totalOsm
          sourceRefs = overpass.sourceRefs
        }
        break
    }

    const sqlParams: any[] = [minX, minY, maxX, maxY]
    const addToSqlParams = (value: any) => {
      sqlParams.push(value)
      return `$${sqlParams.length}`
    }

    const sqlInView = `c.geom && ST_Transform(ST_MakeEnvelope($1, $2, $3, $4, 4326), 3857) AND ST_Intersects(c.geom, ST_Transform(ST_MakeEnvelope($1, $2, $3, $4, 4326), 3857))`
    let sqlInScope: string | null = null
    let cte = ''

    const conditions = [sqlInView]

    // Issue #53: GRB building pre-filtering on the type label (LBLTYPE). Only gbg-1/gbg-2 (hoofdgebouw,
    // Bijgebouw) and gba-1 (verdieping, exported with a fixme) are building candidates; unlabelled polygons stay.
    if (dataSource === 'grb') {
      sqlInScope = `(coalesce(lower(c.type_label), '') = '' OR lower(c.type_label) = ANY(${addToSqlParams(GRB_BUILDING_TYPES)}::text[]))`
      conditions.push(sqlInScope)
    }

    const countSqlParams = [...sqlParams]

    // Candidates without a reference (NULL) are never matched by one
    if (matchMode !== 'geometry')
      conditions.push(`coalesce(c.source_ref <> ALL(${addToSqlParams(sourceRefs)}::text[]), TRUE)`)

    if (matchMode !== 'source' && osmGeometries) {
      cte = `WITH osm AS (SELECT (ST_Dump(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(${addToSqlParams(osmGeometries)}), 4326), 3857))).geom AS geom)`

      const t = addToSqlParams(geometryThreshold)
      conditions.push(`NOT EXISTS (
        SELECT 1 FROM osm o
        WHERE c.geom && o.geom
          AND ST_Intersects(c.geom, o.geom)
          AND ST_Area(ST_Intersection(c.geom, o.geom)) / NULLIF(ST_Area(c.geom), 0) >= ${t}
          AND ST_Area(ST_Intersection(c.geom, o.geom)) / NULLIF(ST_Area(o.geom), 0) >= ${t}
      )`)
    }

    const query = `${cte}
      SELECT ST_AsGeoJSON(ST_Transform(c.geom, 4326)) AS geometry, ${CANDIDATE_COLUMNS.map((col) => `c.${col}`).join(', ')}
      FROM ${CANDIDATE_VIEWS[dataSource]} c
      WHERE ${conditions.join('\n AND ')}
      ORDER BY c.entity, length(c.source_id), c.source_id`

    const rows = await queryGrb(query, sqlParams)

    // Source objects in view, counted apart from the candidates so the matched/coverage stats stay right when
    // Every object is already in OSM (no candidate rows) and in source mode
    const count = await queryGrb(
      `SELECT COUNT(*) AS n FROM ${CANDIDATE_VIEWS[dataSource]} c WHERE ${sqlInView}${sqlInScope === null ? '' : ` AND ${sqlInScope}`}`,
      countSqlParams
    )

    const features: GeoJSON.Feature[] = rows.map(
      ({ geometry, ...properties }: { geometry: string } & Record<string, unknown>) => ({
        geometry: JSON.parse(geometry),
        properties,
        type: 'Feature'
      })
    )

    return {
      features,
      stats: {
        bounds: bounds as [number, number, number, number],
        dataSource,
        matchMode,
        total: features.length,
        totalOsm,
        totalSource: Number(count[0]?.n ?? 0)
      },
      type: 'FeatureCollection'
    }
  } catch (error) {
    console.error('Error in buildings/difference endpoint:', error)
    console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace')
    sendError(
      event,
      createError({
        statusCode: error instanceof OverpassError ? error.statusCode : 500,
        statusMessage:
          error instanceof OverpassError
            ? error.message
            : `Error calculating difference: ${error instanceof Error ? error.message : JSON.stringify(error)}`
      })
    )
    return
  }
})
