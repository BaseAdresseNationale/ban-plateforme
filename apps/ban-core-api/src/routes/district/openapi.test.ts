import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

describe('district OpenAPI', () => {
  it('connects the public paths to the adjacent contract and documents compatibility cases', async () => {
    const [root, contract, entry] = await Promise.all([
      readFile(new URL('../../../openapi.yaml', import.meta.url), 'utf8'),
      readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'),
      readFile(new URL('../../index.ts', import.meta.url), 'utf8'),
    ])
    for (const path of [
      '/api/district/{districtID}',
      '/api/district/cog/{cog}',
      '/api/district/count/{districtID}',
    ]) {
      expect(root).toContain(`  ${path}:`)
      expect(contract).toContain(`  ${path}:`)
    }
    expect(root).toMatch(/\$ref: ['"]\.\/src\/routes\/district\/openapi\.yaml#\/paths\//)
    expect(entry).toContain(
      "app.use('/api/district', createDistrictReadRouter(createDistrictReadRepository(pgPool)))",
    )
    expect(contract).toContain('security: []')
    expect(contract).toContain('communes inactives')
    expect(contract).toContain('mainCog')
    expect(contract).toContain('lastRecordDate:')
    expect(contract).toContain('DistrictCounts:')
    expect(contract).toContain('commonToponymCount:')
    expect(contract).toContain('addressCount:')
    expect(contract).toMatch(/(['"])404\1:/)
    expect(contract).toMatch(/(['"])500\1:/)
  })
})
