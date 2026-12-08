import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// Fixtures et preparation
// -----------------------
// Le projet ne depend pas encore d'un parseur OpenAPI/YAML. Ce test reste donc
// volontairement textuel : il verrouille les routes et schemas critiques sans
// ajouter de dependance uniquement pour ce controle. Les délimiteurs de chaînes
// YAML ne font pas partie du contrat.
const rootDir = path.resolve(import.meta.dirname, '../..')
const openApiPath = path.join(rootDir, 'openapi.yaml')
const apiIndexPath = path.join(rootDir, 'src/index.ts')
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

    expect(apiIndex).toContain("app.use('/api/reports', reportRoutes)")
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
