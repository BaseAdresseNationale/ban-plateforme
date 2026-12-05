import { fileURLToPath } from 'node:url'

import SwaggerParser from '@apidevtools/swagger-parser'
import { describe, expect, it } from 'vitest'

describe('lookup V1 OpenAPI', () => {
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
    expect(response.content?.['application/json']?.schema?.oneOf).toHaveLength(3)
  })
})
