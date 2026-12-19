import { spawnSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

describe('beautifyUppercased', () => {
  it('loads the locked beautifier in native Node ESM', () => {
    const entryPoint = new URL('./string.ts', import.meta.url).href
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `const { beautifyUppercased } = await import(${JSON.stringify(entryPoint)})
console.log(beautifyUppercased('RUE DES TILLEULS'))`,
      ],
      { encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe('Rue des Tilleuls')
  })
})
