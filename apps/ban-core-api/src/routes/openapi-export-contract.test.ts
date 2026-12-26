import { readFile } from 'node:fs/promises'
import path from 'node:path'

import SwaggerParser from '@apidevtools/swagger-parser'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { bundleOpenApi } from '../documentation/openapi.js'

// Contrat transversal : montages Express, document assemblé et schémas d'exports.
// Les assertions textuelles historiques sont conservées sur le contenu de famille.
const rootDir = path.resolve(import.meta.dirname, '../..')
const openApiPath = path.join(rootDir, 'src/routes/data/exports/openapi.yaml')
const apiIndexPath = path.join(rootDir, 'src/app.ts')
const exportReportRoutePath = path.join(rootDir, 'src/routes/reports/exports.ts')

const readContractFiles = async () => {
  const [openApi, apiIndex, exportReportRoute] = await Promise.all([
    readFile(openApiPath, 'utf8'),
    readFile(apiIndexPath, 'utf8'),
    readFile(exportReportRoutePath, 'utf8'),
  ])

  return {
    openApi,
    apiIndex,
    exportReportRoute,
  }
}

const expectPathDocumented = (openApi: string, pathName: string) => {
  expect(openApi).toContain(`  ${pathName}:`)
  expect(openApi).toContain('    get:')
}

// Tests
// -----
describe('OpenAPI export contract', () => {
  it('preserves the three export operations and schemas after resolving family references', async () => {
    const bundled = await bundleOpenApi()
    const resolved = await SwaggerParser.dereference(structuredClone(bundled), {
      resolve: { http: false },
    })
    const parser = new SwaggerParser()
    await parser.resolve(path.join(rootDir, 'openapi.yaml'), { resolve: { http: false } })
    const family = parser.$refs.get(openApiPath) as Record<string, unknown>
    const expected = await SwaggerParser.dereference(
      {
        openapi: '3.1.0',
        info: { title: 'Exports', version: 'test' },
        paths: {},
        components: {},
        ...family,
      },
      { resolve: { http: false } },
    )
    for (const pathName of [
      '/api/data/full/{dep}',
      '/api/data/diff/{dep}',
      '/api/reports/exports/{token}',
    ]) {
      expect(resolved.paths?.[pathName]).toEqual(expected.paths?.[pathName])
    }
    const lookup = await SwaggerParser.dereference(path.join(rootDir, 'docs/lookup/openapi.yaml'), {
      resolve: { http: false },
    })
    if (!('components' in lookup) || !('components' in expected))
      throw new Error('Missing OpenAPI components')
    for (const name of ['Commune', 'Toponym', 'Address']) {
      const schema = lookup.components?.schemas?.[name]
      expect(schema).toBeDefined()
      expect(expected.components?.schemas).not.toHaveProperty(name)
      Object.assign(expected.components?.schemas ?? {}, { [name]: schema })
    }
    const alerts = parser.$refs.get(path.join(rootDir, 'src/routes/alerts/openapi.yaml')) as {
      components: { securitySchemes: Record<string, unknown> }
    }
    expect(expected.components).not.toHaveProperty('securitySchemes')
    Object.assign(expected.components ?? {}, { securitySchemes: alerts.components.securitySchemes })
    expect('components' in resolved ? resolved.components : undefined).toEqual(
      'components' in expected ? expected.components : undefined,
    )
  })
  it('documents the async export request routes', async () => {
    const { openApi } = await readContractFiles()

    expectPathDocumented(openApi, '/api/data/full/{dep}')
    expectPathDocumented(openApi, '/api/data/diff/{dep}')

    expect(openApi).toContain('summary: Demander un export FULL asynchrone')
    expect(openApi).toContain('summary: Demander un export differentiel asynchrone')
    expect(openApi).toMatch(/(['"])202\1:/)
    expect(openApi).toMatch(/\$ref: (['"])#\/components\/schemas\/AsyncExportAcceptedResponse\1/)
    expect(openApi).toContain('exportType: full')
    expect(openApi).toContain('exportType: diff')
    expect(openApi).toContain('- pending')
  })

  it('documents the export report route mounted by Express', async () => {
    const { openApi, apiIndex, exportReportRoute } = await readContractFiles()

    expect(apiIndex).toContain("app.use('/api/reports', options.reportRoutes)")
    expect(exportReportRoute).toContain("app.get('/exports/:token', getExportReportRouteHandler)")

    expectPathDocumented(openApi, '/api/reports/exports/{token}')
    expect(openApi).not.toContain('/api/data/exports/{token}')
    expect(openApi).toContain("summary: Consulter le rapport d'une demande d'export")
    expect(openApi).toMatch(/(['"])200\1:/)
    expect(openApi).toMatch(/(['"])404\1:/)
    expect(openApi).toMatch(/\$ref: (['"])#\/components\/schemas\/AsyncExportStatusResponse\1/)
  })

  it('documents the export report statuses and output payload', async () => {
    const { openApi } = await readContractFiles()

    for (const status of ['pending', 'processing', 'success', 'error']) {
      expect(openApi).toContain(`- ${status}`)
    }

    for (const property of [
      'token:',
      'exportType:',
      'count:',
      'message:',
      'report:',
      'createdAt:',
      'updatedAt:',
      'storage: s3',
      'bucket: ban-exports',
    ]) {
      expect(openApi).toContain(property)
    }
  })
})

// Contrat transversal : le chemin public agrège les deux opérations du fragment.
it('exposes commune statuses through the root OpenAPI with valid response objects', async () => {
  const object = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Expected YAML object')
    return value as Record<string, unknown>
  }
  const root = object(parse(await readFile(path.join(rootDir, 'openapi.yaml'), 'utf8')))
  const route = object(object(root.paths)['/api/alerts/statuts-communes'])
  expect(Object.keys(route)).toEqual(['$ref'])
  expect(route.$ref).toBe('./src/routes/alerts/openapi.yaml#/paths/~1api~1alerts~1statuts-communes')
  if (typeof route.$ref !== 'string') throw new Error('Missing local reference')
  const [file, pointer] = route.$ref.split('#')
  const fragment = object(parse(await readFile(path.resolve(rootDir, file), 'utf8')))
  let value: unknown = fragment
  for (const token of pointer.slice(1).split('/'))
    value = object(value)[token.replaceAll('~1', '/').replaceAll('~0', '~')]
  const operations = object(value)
  expect(Object.keys(operations).sort()).toEqual(['get', 'post'])
  for (const method of ['get', 'post']) {
    const operation = object(operations[method])
    const responses = object(operation.responses)
    expect(Object.keys(responses).sort()).toEqual(
      method === 'get' ? ['200', '400', '500'] : ['200', '400', '413', '500'],
    )
    for (const [status, response] of Object.entries(responses)) {
      const schema = object(response)
      // Une virgule non quotée dans un flow mapping crée des clés parasites.
      expect(Object.keys(schema)).toEqual(status === '200' ? ['$ref'] : ['description'])
      if (status === '200') {
        expect(schema.$ref).toBe('#/components/responses/Statuses')
        expect(object(object(fragment.components).responses).Statuses).toBeDefined()
      } else expect(schema.description).toEqual(expect.any(String))
    }
    expect(object(responses['500']).description).toBe(
      'Capacité de consultation atteinte, stockage ou Dépôt indisponible, ou publication instable, ambiguë ou de format incompatible',
    )
  }
})
