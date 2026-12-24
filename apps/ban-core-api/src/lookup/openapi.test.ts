import { fileURLToPath } from 'node:url'

import SwaggerParser from '@apidevtools/swagger-parser'
import { describe, expect, it } from 'vitest'

import { bundleOpenApi } from '../documentation/openapi.js'

describe('lookup V1 OpenAPI', () => {
  it('keeps the four discriminator targets reachable in the assembled contract', async () => {
    const document = await bundleOpenApi()
    const response = document.paths?.['/api/lookup/v1/{id}']?.get?.responses?.['200'] as {
      content: Record<string, { schema: { discriminator: { mapping: Record<string, string> } } }>
    }
    const { mapping } = response.content['application/json'].schema.discriminator
    expect(mapping).toEqual({
      commune: '#/components/schemas/Commune',
      voie: '#/components/schemas/Toponym',
      'lieu-dit': '#/components/schemas/Toponym',
      numero: '#/components/schemas/Address',
    })
    for (const ref of Object.values(mapping)) {
      expect(document).toHaveProperty(ref.slice(2).split('/'))
    }
  })

  it('resolves the actual API root and documents the mounted operation and all outcomes', async () => {
    const document = await SwaggerParser.validate(
      fileURLToPath(new URL('../../openapi.yaml', import.meta.url)),
      { resolve: { http: false } },
    )
    const operation = document.paths?.['/api/lookup/v1/{id}']?.get
    expect(operation?.security).toEqual([])
    expect(Object.keys(operation?.responses ?? {}).sort()).toEqual(['200', '400', '404', '503'])
    expect(operation?.parameters).toHaveLength(1)
    expect(operation?.parameters?.[0]).toMatchObject({
      name: 'id',
      in: 'path',
      required: true,
      schema: { type: 'string', minLength: 1, maxLength: 512 },
    })
    expect(document.paths).toHaveProperty('/api/data/full/{dep}')
    expect(document.paths).toHaveProperty('/api/reports/exports/{token}')
    expect(document.paths).not.toHaveProperty('/lookup/{id}')
    expect(document.paths).not.toHaveProperty('/api/lookup/v2/{id}')
    const response = operation?.responses?.['200'] as {
      content?: Record<string, { schema?: { oneOf?: unknown[] } }>
    }
    const representations = response.content?.['application/json']?.schema?.oneOf
    expect(representations).toHaveLength(3)
    const commune = representations?.[0] as { properties: Record<string, unknown> }
    const address = representations?.[2] as {
      allOf: { properties: Record<string, { properties: Record<string, unknown> }> }[]
    }
    const code = {
      type: 'string',
      description: 'Code communal source COG, dont la casse est conservée.',
    }
    expect(commune.properties.id).toEqual(code)
    expect(address.allOf[1].properties.commune.properties.id).toEqual(code)
    expect(address.allOf[1].properties.cleInterop).toEqual({
      type: 'string',
      description: 'Clé d’interopérabilité conservée, distincte de l’identifiant legacy.',
    })
  })
})
