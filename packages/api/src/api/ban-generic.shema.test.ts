import { describe, expect, it } from 'vitest'

import { banGeometrySchema, jsonValueSchema } from './ban-generic.shema.js'

describe('stored coordinate and enrichment validation', () => {
  it('retains the supplied projection and its reference identifier', () => {
    const geometry = {
      type: 'Point',
      coordinates: ['166', '-22'],
      legalMapProjection: {
        system: 'EPSG:3163',
        systemName: 'RGNC91-93 / Lambert NC',
        coordinates: ['400000.1234', '200000.5678'],
      },
    }
    expect(banGeometrySchema.parse(geometry)).toEqual({
      type: 'Point',
      coordinates: [166, -22],
      legalMapProjection: {
        ...geometry.legalMapProjection,
        coordinates: [400000.1234, 200000.5678],
      },
    })
    expect(
      banGeometrySchema.safeParse({
        ...geometry,
        legalMapProjection: {
          system: 'EPSG:3163',
          coordinates: [1],
        },
      }).success,
    ).toBe(false)
  })

  it('permits JSON enrichment values but rejects non-JSON values', () => {
    const value = {
      laPoste: { libellesAcheminement: { '96001': 'COMMUNE FICTIVE' } },
      dgfip: { cadastre: ['960010000A0001'] },
    }
    expect(jsonValueSchema.parse(value)).toEqual(value)
    expect(jsonValueSchema.safeParse({ invalid: undefined }).success).toBe(false)
    expect(jsonValueSchema.safeParse({ invalid: Number.NaN }).success).toBe(false)
  })
})
