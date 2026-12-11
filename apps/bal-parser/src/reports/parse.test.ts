import { readFileSync } from 'node:fs'

import Papa from 'papaparse'
import { describe, expect, it } from 'vitest'

import type { ReportImportCommand } from '@ban/shared-lib'

import { parseReportImport } from './parse.js'

const district = 'e2b5c142-3eb3-4d07-830a-3d1a59195dfd'
const toponym = '787ca7cf-8072-47ae-a8c6-98a62a8dd90c'
const address = '03fb190a-cf5b-4f48-a1ab-7caa4d10e157'
const another = 'd19b14c9-d9d0-478f-b741-c973d05c343f'
const command = (payload: string, format: ReportImportCommand['format'] = 'csv') => ({
  version: 1,
  importId: '00000000-0000-4000-8000-000000000001',
  sourceId: 'fixture-producer',
  format,
  payload,
  receivedAt: '2026-11-17T10:00:00Z',
})
const csv = (rows: Record<string, string>[], columns?: string[]) =>
  Papa.unparse(rows, {
    delimiter: ';',
    columns,
  })
const row = (extra: Record<string, string> = {}) => ({
  id_ban_commune: district,
  id_ban_toponyme: toponym,
  id_ban_adresse: address,
  ban_report_operation: 'update',
  ...extra,
})
const point = (extra: Record<string, string> = {}) => ({
  position: 'entrée',
  long: '2.1234567',
  lat: '48.1234567',
  ...extra,
})
const canonical = (extra: Record<string, unknown> = {}) => ({
  type: 'address',
  operation: 'update',
  targetId: address,
  districtId: district,
  changes: { number: 12 },
  ...extra,
})
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

describe('parseReportImport CSV', () => {
  it('conserve le parent absent ou masqué lors d’une renumérotation', () => {
    const minimal = {
      id_ban_commune: district,
      id_ban_adresse: address,
      numero: '12',
      ban_report_operation: 'update',
    }
    for (const value of [minimal, { ...minimal, id_ban_toponyme: '#' }]) {
      const parsed = parseReportImport(command(csv([value])))
      expect(parsed.errors).toEqual([])
      expect(parsed.reports[0].changes).not.toHaveProperty('mainToponymID')
      expect(parsed.reports[0].changes.number).toBe(12)
    }
  })
  it('ingère les sept cas issus du fichier Cocorico corrigé et adapté au contrat 1.5', () => {
    const payload = fixture('reports-cocorico.1.5.csv')
    const parsed = parseReportImport(command(payload))
    expect(parsed.errors).toEqual([])
    expect(parsed.total).toBe(7)
    expect(parsed.reportRows).toEqual([2, 3, 4, 5, 6, 7, 8])
    expect(parsed.reports.map((report) => [report.type, report.operation])).toEqual([
      ['address', 'update'],
      ['toponym', 'update'],
      ['address', 'update'],
      ['toponym', 'create'],
      ['address', 'create'],
      ['address', 'disable'],
      ['toponym', 'disable'],
    ])
    expect(parsed.reports[0].targetId).toBe(another)
    expect(parsed.reports[0].changes.number).toBe(3)
    expect(parsed.reports[0].changes.positions).toBeUndefined()
    expect(parsed.reports[1].changes.labelChanges?.fra).toBe('Route de la Grande Fée')
    expect(parsed.reports[2].changes.number).toBe(1)
    expect(parsed.reports[3].targetId).toBe(parsed.reports[4].changes.mainToponymID)
    expect(parsed.reports[4].changes.postalCodes).toEqual(['96000'])
    expect(parsed.reports[5].changes).toEqual({})
  })

  it('préserve les références utilisateur et leurs cas multipositions', () => {
    const payload = fixture('bal-cocorico-reference.1.4.csv')
    const parsed = Papa.parse<Record<string, string>>(payload, {
      delimiter: ';',
      header: true,
      skipEmptyLines: true,
    })
    expect(parsed.errors).toEqual([])
    expect(parsed.data).toHaveLength(34)
    expect(
      parsed.data
        .filter((record) => record.id_ban_adresse === address)
        .map((record) => record.position),
    ).toEqual(['entrée', 'logement'])
    const corrected = Papa.parse<Record<string, string>>(
      readFileSync(
        new URL('./fixtures/reports-cocorico-corrected.1.4.csv', import.meta.url),
        'utf8',
      ),
      { delimiter: ';', header: true, skipEmptyLines: true },
    ).data
    expect(corrected[0].id_ban_adresse).toBe(another)
    expect(corrected[3].id_ban_adresse).toBe('')
    expect(corrected[3].id_ban_toponyme).toBe(corrected[4].id_ban_toponyme)
    expect(corrected[4].id_ban_adresse).toBe('e6278261-1a1b-4606-8142-a8f2d06738fa')
  })

  it('distingue vide, masquage, colonne absente et caractère # littéral', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({
            numero: '12',
            suffixe: '',
            ban_code_postal: '',
            certification_commune: '#',
            lieudit_complement_nom: '\\#',
            lieudit_complement_nom_eus: '#',
          }),
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].changes).toMatchObject({
      number: 12,
      suffix: null,
      postalCodes: [],
      labelChanges: { fra: '#' },
    })
    expect(parsed.reports[0].changes.certified).toBeUndefined()
    expect(parsed.reports[0].changes.labelChanges).not.toHaveProperty('eus')
    expect(parsed.reports[0].changes.secondaryToponymIDs).toBeUndefined()
  })

  it('efface uniquement la langue fournie et ignore une traduction du français par défaut', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({
            lieudit_complement_nom: '#',
            lieudit_complement_nom_eus: '',
            lieudit_complement_nom_fra: 'Copie à ignorer',
          }),
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].changes.labelChanges).toEqual({ eus: null })
  })

  it('prend en charge commune et toponyme avec priorité du libellé BAL 1.5', () => {
    const parsed = parseReportImport(
      command(
        csv([
          {
            id_ban_commune: district,
            id_ban_toponyme: '',
            id_ban_adresse: '',
            ban_report_operation: 'update',
            commune_nom: 'Commune fictive',
            commune_insee: '96001',
            toponyme: '#',
            voie_nom: '#',
          },
          {
            id_ban_commune: district,
            id_ban_toponyme: toponym,
            id_ban_adresse: '',
            ban_report_operation: 'update',
            commune_nom: '#',
            commune_insee: '#',
            toponyme: 'Nom 1.5',
            voie_nom: 'Ancien nom',
          },
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0]).toMatchObject({
      type: 'district',
      changes: {
        inseeCode: '96001',
        labelChanges: { fra: 'Commune fictive' },
      },
    })
    expect(parsed.reports[1]).toMatchObject({
      type: 'toponym',
      changes: {
        labelChanges: { fra: 'Nom 1.5' },
      },
    })
  })

  it('reconnaît les traductions voie_nom du contrat 1.4', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({
            id_ban_adresse: '',
            voie_nom: 'Nom français',
            voie_nom_eus: 'Nom basque',
          }),
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].changes.labelChanges).toEqual({
      fra: 'Nom français',
      eus: 'Nom basque',
    })
  })

  it('conserve la dernière date métier sans la confondre avec la date du signalement', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({
            numero: '1',
            date_der_maj: '2021-09-06',
            ban_report_date: '2026-11-17T10:00:00+01:00',
          }),
          row({
            numero: '1',
            date_der_maj: '2022-08-23T00:00:00.000Z',
            ban_report_date: '2026-11-17T10:00:00+01:00',
          }),
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].changes.updatedAt).toBe('2022-08-23T00:00:00.000Z')
    expect(parsed.reports[0].reportedAt).toBe('2026-11-17T10:00:00+01:00')
    expect(parsed.receivedAt).toBe('2026-11-17T10:00:00Z')
    const invalid = parseReportImport(
      command(csv([row({ numero: '1', date_der_maj: '2026-02-31' })])),
    )
    expect(invalid.errors[0].code).toBe('invalid_date')
    const invalidIso = parseReportImport(
      command(csv([row({ numero: '1', date_der_maj: '2026-02-31T12:00:00Z' })])),
    )
    expect(invalidIso.errors[0].code).toBe('invalid_date')
  })

  it('fusionne les positions sans les dédupliquer et donne priorité au marqueur principal', () => {
    const first = row({
      ...point(),
      numero: '1',
      ban_report_external_ref: 'multi',
      ban_position_principale: '0',
    })
    const second = row({
      ...point({ position: 'logement', long: '2.2' }),
      numero: '2',
      ban_report_external_ref: 'multi',
      ban_position_principale: '1',
    })
    const parsed = parseReportImport(command(csv([first, second, first])))
    expect(parsed.errors).toEqual([])
    expect(parsed.reports).toHaveLength(1)
    expect(parsed.reports[0].positionMode).toBe('all')
    expect(parsed.reports[0].changes.positions).toHaveLength(3)
    expect(parsed.reports[0].changes.positions?.map((position) => position.type)).toEqual([
      'unit identifier',
      'entrance',
      'entrance',
    ])
    expect(parsed.reports[0].changes.number).toBe(1)
  })

  it('ne compte comme positions que les lignes dont la localisation est renseignée', () => {
    const first = row({ ...point(), numero: '1' })
    const ignored = row({ ...point({ position: '#', long: '#', lat: '#' }), numero: '2' })
    const parsed = parseReportImport(command(csv([first, ignored])))
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].positionMode).toBe('main')
    expect(parsed.reports[0].changes.positions).toHaveLength(1)
    expect(parsed.reports[0].changes.number).toBe(2)
  })

  it('isole le groupe possédant plusieurs positions principales', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({ ...point(), ban_position_principale: '1', ban_report_external_ref: 'bad' }),
          row({ ...point(), ban_position_principale: '1', ban_report_external_ref: 'bad' }),
          row({
            ...point(),
            id_ban_adresse: another,
            ban_position_principale: '1',
            ban_report_external_ref: 'good',
          }),
        ]),
      ),
    )
    expect(parsed.reports).toHaveLength(1)
    expect(parsed.reports[0].targetId).toBe(another)
    expect(parsed.reportRows).toEqual([4])
    expect(parsed.errors.map((error) => [error.row, error.code])).toEqual([
      [2, 'multiple_main_positions'],
      [3, 'multiple_main_positions'],
    ])
  })

  it('rejette les cellules obligatoires vides, UUID invalides et coordonnées incomplètes', () => {
    const cases: Record<string, string>[] = [
      { numero: '' },
      { id_ban_adresse: 'e6278261-1a1b-4606-0142-a8f2d06738fa' },
      { long: '2.1', lat: '#', position: 'entrée' },
      { ...point({ long: '181' }) },
      { certification_commune: '' },
    ]
    for (const extra of cases) {
      const parsed = parseReportImport(command(csv([row(extra)])))
      expect(parsed.reports).toEqual([])
      expect(parsed.errors).toHaveLength(1)
      expect(parsed.errors[0].row).toBe(2)
    }
  })

  it('autorise un disable limité aux identifiants même si les autres cellules sont vides', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({
            ban_report_operation: 'disable',
            numero: '',
            long: '',
            lat: '',
            certification_commune: '',
          }),
        ]),
      ),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.reports[0].changes).toEqual({})
  })

  it('refuse une référence externe partagée par des cibles différentes', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({ numero: '1', ban_report_external_ref: 'same' }),
          row({ numero: '2', id_ban_adresse: another, ban_report_external_ref: 'same' }),
        ]),
      ),
    )
    expect(parsed.reports).toEqual([])
    expect(parsed.errors).toHaveLength(2)
    expect(parsed.errors.every((error) => error.code === 'inconsistent_metadata')).toBe(true)
  })

  it('rejette le groupe si une ligne de même référence a des métadonnées invalides', () => {
    const parsed = parseReportImport(
      command(
        csv([
          row({ numero: '1', ban_report_external_ref: 'same' }),
          row({ numero: '2', id_ban_adresse: 'invalide', ban_report_external_ref: 'same' }),
        ]),
      ),
    )
    expect(parsed.reports).toEqual([])
    expect(parsed.errors.map((error) => error.row)).toEqual([2, 3])
  })

  it('ignore les extensions et la source BAL mais refuse une source de signalement fournie', () => {
    const parsed = parseReportImport(
      command(csv([row({ numero: '12', source: 'commune', colonne_libre: 'texte' })])),
    )
    expect(parsed.errors).toEqual([])
    expect(parsed.sourceId).toBe('fixture-producer')
    expect(parsed.reports[0]).not.toHaveProperty('source')
    const spoof = parseReportImport(
      command(csv([row({ numero: '12', ban_report_source: 'autre' })])),
    )
    expect(spoof.reports).toEqual([])
    expect(spoof.errors[0].code).toBe('untrusted_source')
  })

  it('refuse en-tête dupliqué, quotes rompues et lignes de longueur incorrecte', () => {
    const duplicate = parseReportImport(command('id_ban_commune;id_ban_commune\na;b'))
    expect(duplicate.errors[0].code).toBe('invalid_header')
    const broken = parseReportImport(command('id_ban_commune;numero\n"oops;1'))
    expect(broken.reports).toEqual([])
    const valid = csv([row({ numero: '1' })])
    const length = parseReportImport(command(`${valid};extra`))
    expect(length.reports).toEqual([])
    expect(length.errors[0].code).toBe('invalid_csv')
  })
})

describe('parseReportImport JSON et NDJSON', () => {
  it('accepte une soumission ou un tableau et contrôle le schéma strict', () => {
    expect(parseReportImport(command(JSON.stringify(canonical()), 'json')).reports).toHaveLength(1)
    const parsed = parseReportImport(
      command(
        JSON.stringify([
          canonical(),
          canonical({ sourceId: 'usurpation' }),
          canonical({ changes: { number: -1 } }),
        ]),
        'json',
      ),
    )
    expect(parsed.reports).toHaveLength(1)
    expect(parsed.errors.map((error) => error.row)).toEqual([2, 3])
    expect(parsed.reportRows).toEqual([1])
  })

  it('consomme des soumissions NDJSON et retourne les erreurs de chaque ligne', () => {
    const payload = `${JSON.stringify(canonical())}\n{invalid}\n`
    const parsed = parseReportImport(command(payload, 'ndjson'))
    expect(parsed.reports).toHaveLength(1)
    expect(parsed.errors[0].row).toBe(2)
    expect(parsed.reportRows).toEqual([1])
  })

  it('réimporte les soumissions des exports dédiés en ignorant leur source historique', () => {
    const payload = [
      { meta: { note: 'stream-start', format: 'ban-change-reports', formatVersion: '0.5' } },
      { report: { sourceId: 'ancienne-source' }, submission: canonical() },
      { meta: { note: 'stream-end', stats: { count: 1 } } },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n')
    const parsed = parseReportImport(command(payload, 'ndjson'))
    expect(parsed.errors).toEqual([])
    expect(parsed.sourceId).toBe('fixture-producer')
    expect(parsed.reports).toHaveLength(1)
    expect(parsed.reportRows).toEqual([2])
    const obsoleteVersion = payload.replace('"formatVersion":"0.5"', '"formatVersion":"1.0"')
    expect(parseReportImport(command(obsoleteVersion, 'ndjson')).errors[0].code).toBe(
      'invalid_stream',
    )
    const incompletePayload = payload.split('\n').slice(0, -1).join('\n')
    const incomplete = parseReportImport(command(incompletePayload, 'ndjson'))
    expect(incomplete.reports).toEqual([])
    expect(incomplete.errors[0].code).toBe('invalid_stream')
    const wrongPayload = payload.replace('"count":1', '"count":2')
    const wrongCount = parseReportImport(command(wrongPayload, 'ndjson'))
    expect(wrongCount.errors[0].code).toBe('invalid_stream')
  })

  it('limite les imports et ne révèle jamais les valeurs fautives dans les erreurs', () => {
    const sensitive = 'valeur-confidentielle-fictive'
    const value = canonical({ author: sensitive, targetId: sensitive })
    const parsed = parseReportImport(command(JSON.stringify(value), 'json'))
    expect(JSON.stringify(parsed.errors)).not.toContain(sensitive)
    const many = JSON.stringify(Array.from({ length: 1001 }, () => canonical()))
    const tooMany = parseReportImport(command(many, 'json'))
    expect(tooMany.errors[0].code).toBe('report_limit')
    const oversized = parseReportImport(command('x'.repeat(20 * 1024 * 1024 + 1), 'json'))
    expect(oversized.errors[0].code).toBe('size_limit')
  })
})
