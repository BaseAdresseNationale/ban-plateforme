import { describe, expect, it } from 'vitest'

import type { BalRow } from '@ban/rabbitmq'

import {
  contributionDigest,
  enricherFromRoutingKey,
  expectedEnrichers,
  fuseContributions,
  parseContribution,
} from './contribution.js'

const base = { __balRowIndex: 0, voie_nom: 'Voie fictive', numero: '2' }

const message = (rows: BalRow[] = [base], meta?: Record<string, unknown>) => ({
  id: 'synthetic-bal',
  rows,
  meta,
})

describe('enrichment contributions', () => {
  it('accepts only the five canonical enrichment routes', () => {
    expect(expectedEnrichers).toEqual([
      'beautifier',
      'target-key',
      'old-district',
      'postal-code',
      'ban-district-admin',
    ])
    for (const enricher of expectedEnrichers) {
      expect(enricherFromRoutingKey(`bal.enriched.${enricher}`)).toBe(enricher)
    }
    expect(() => enricherFromRoutingKey('bal.enriched.unknown')).toThrow('Unknown enrichment route')
  })

  it('canonicalizes row order and indexes and ignores the legacy transport timestamp', () => {
    const a = parseContribution(
      message([base, { ...base, __balRowIndex: 1 }], {
        filename: 'fictive',
        orchestratedAt: '2026-01-01',
      }),
    )
    const b = parseContribution(
      JSON.stringify({
        id: a.id,
        rows: [
          { ...base, __balRowIndex: '1' },
          { ...base, __balRowIndex: '0' },
        ],
        meta: { orchestratedAt: '2026-02-01', filename: 'fictive' },
      }),
    )
    expect(a).toEqual(b)
    expect(contributionDigest(a)).toBe(contributionDigest(b))
    expect(a.meta).toEqual({ filename: 'fictive' })
  })

  it('checks row indexes and rejects repeated or missing indexes', () => {
    expect(() => parseContribution(message([base, base]))).toThrow('Duplicate BAL row index')
    expect(() => parseContribution({ id: 'synthetic', rows: [{}] })).toThrow(
      'Invalid BAL row index',
    )
  })

  it('sends one context on the first indexed row per district, regardless of arrival order', () => {
    const rows = ['abc', 'def', undefined, 'ABC', 'DEF', 'ghi'].map(
      (id_ban_commune, __balRowIndex) => ({
        ...base,
        __balRowIndex,
        id_ban_commune,
      }),
    )
    const other = parseContribution(message(rows))
    const admin = parseContribution(message([...rows].reverse()))
    admin.rows[3].ban_enrich_administrative_context = { revision: 1 }
    admin.rows[1].ban_enrich_administrative_context = { revision: 3 }
    admin.rows[4].ban_enrich_administrative_context = { revision: 3 }
    const inputs = {
      beautifier: other,
      'target-key': other,
      'old-district': other,
      'postal-code': other,
      'ban-district-admin': admin,
    }
    const before = structuredClone(admin)
    const result = fuseContributions(inputs)
    expect(result.rows).toStrictEqual([
      { ...rows[0], ban_enrich_administrative_context: { revision: 1 } },
      { ...rows[1], ban_enrich_administrative_context: { revision: 3 } },
      ...rows.slice(2),
    ])
    expect(admin).toEqual(before)
    expect(JSON.stringify(fuseContributions(inputs))).toBe(JSON.stringify(result))
    admin.rows[0].ban_enrich_administrative_context = { revision: 1 }
    expect(fuseContributions(inputs)).toEqual(result)
    admin.rows[0].ban_enrich_administrative_context = { revision: 2 }
    expect(() => fuseContributions(inputs)).toThrow('Conflicting administrative contexts')
  })

  it('uses the owner of each enrichment field and preserves the original rows', () => {
    const baseWithLegacyKeys = {
      ...base,
      ban_enrich_postal: { code: 'ancienne-valeur' },
      ban_enrich_administrative_context: { revision: 99 },
      ban_enrich_beautified_suffixe: 'ancienne-valeur',
      ban_enrich_old_district_code: 'ancienne-valeur',
      ban_enrich_legacy_deprecated_id_address: 'ancienne-valeur',
    }
    const beauty = parseContribution(
      message([{ ...baseWithLegacyKeys, ban_enrich_beautified_suffixe: 'bis' }]),
    )
    const target = parseContribution(
      message([
        {
          ...baseWithLegacyKeys,
          ban_enrich_ban_target_keys_address: ['fiction'],
          ban_enrich_legacy_deprecated_id_address: '96001_a001_00002',
        },
      ]),
    )
    const old = parseContribution(message([{ ...base, ban_enrich_old_district_code: '' }]))
    const postal = parseContribution(message([{ ...base, ban_enrich_postal: { code: '00000' } }]))
    const administrative = parseContribution(
      message([{ ...base, ban_enrich_administrative_context: { revision: 1 } }]),
    )
    const before = structuredClone({ beauty, target, old, postal, administrative })
    const expected = {
      id: 'synthetic-bal',
      rows: [
        {
          ...base,
          ban_enrich_beautified_suffixe: 'bis',
          ban_enrich_ban_target_keys_address: ['fiction'],
          ban_enrich_legacy_deprecated_id_address: '96001_a001_00002',
          ban_enrich_old_district_code: '',
          ban_enrich_postal: { code: '00000' },
          ban_enrich_administrative_context: { revision: 1 },
        },
      ],
    }
    const result = fuseContributions({
      'old-district': old,
      'target-key': target,
      beautifier: beauty,
      'postal-code': postal,
      'ban-district-admin': administrative,
    })
    expect(result).toEqual(expected)
    expect(JSON.stringify(result)).toBe(
      JSON.stringify(
        fuseContributions({
          beautifier: beauty,
          'target-key': target,
          'old-district': old,
          'postal-code': postal,
          'ban-district-admin': administrative,
        }),
      ),
    )
    expect({ beauty, target, old, postal, administrative }).toEqual(before)
  })

  it('refuses different source records and a missing row', () => {
    const beauty = parseContribution(message())
    const old = parseContribution(message())
    const other = { 'postal-code': old, 'ban-district-admin': old }
    expect(() =>
      fuseContributions({
        beautifier: beauty,
        'target-key': parseContribution(message([{ ...base, numero: '3' }])),
        'old-district': old,
        ...other,
      }),
    ).toThrow('Contributions disagree on source rows')
    expect(() =>
      fuseContributions({
        beautifier: beauty,
        'target-key': parseContribution(message([base, { ...base, __balRowIndex: 1 }])),
        'old-district': old,
        ...other,
      }),
    ).toThrow('Contributions disagree on deposit metadata or row count')
  })
})
