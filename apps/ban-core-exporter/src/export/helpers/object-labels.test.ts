import { describe, expect, it } from 'vitest'

import { objectLabels } from './object-labels.js'

describe('publication labels', () => {
  it('separates the main label and alternatives without mutating their order', () => {
    const labels = [
      { isoCode: 'fra', value: '' },
      { isoCode: 'fra', value: 'Maison fictive' },
      { isoCode: 'eng', value: 'Fictional house' },
      { isoCode: 'fra', value: 'Autre nom fictif' },
    ]
    const original = structuredClone(labels)
    expect(objectLabels({ labels })).toEqual({
      label: labels[1],
      alternativeLabels: labels.slice(2),
    })
    expect(labels).toEqual(original)
  })

  it('represents a missing address label and accepts an already published object', () => {
    expect(objectLabels({ labels: [] })).toEqual({ label: null, alternativeLabels: [] })
    const published = {
      label: { isoCode: 'fra', value: 'Maison fictive' },
      alternativeLabels: [],
    }
    expect(objectLabels(published)).toEqual(published)
  })
})
