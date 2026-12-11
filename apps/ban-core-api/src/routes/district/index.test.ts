import { describe, expect, it, vi } from 'vitest'

import { createDistrictReadRouter } from './index.js'

// Le contrat de montage complète les unités des handlers sans écoute réseau ni connexion.
describe('district read router', () => {
  it('mounts only the three reads, COG before UUID, without opening dependencies', () => {
    const repository = { findById: vi.fn(), findByCog: vi.fn(), findCounts: vi.fn() }
    const router = createDistrictReadRouter(repository)
    const routes = router.stack.map((layer) => ({
      path: layer.route?.path,
      methods: layer.route?.stack.map((handler) => handler.method),
    }))
    expect(routes).toEqual([
      { path: '/cog/:cog', methods: ['get'] },
      { path: '/count/:districtID', methods: ['get'] },
      { path: '/:districtID', methods: ['get'] },
    ])
    expect(repository.findById).not.toHaveBeenCalled()
    expect(repository.findByCog).not.toHaveBeenCalled()
    expect(repository.findCounts).not.toHaveBeenCalled()
  })
})
