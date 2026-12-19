import { Readable } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { parseBalForBan } from './parseBalForBan.js'

const legacyCsv =
  'id_ban_commune;voie_nom;numero;long;date_der_maj;certification_commune;annexe\r\n' +
  ';Voie fictive;0;2.500;2026-01-02;1;"note\nmultiligne"'

describe('parseBalForBan', () => {
  it('preserves an empty BAL 1.4 number with three identifiers without inventing zero', async () => {
    const [row] = await parseBalForBan(
      'id_ban_commune;id_ban_toponyme;id_ban_adresse;voie_nom;numero\n' +
        '00000000-0000-4000-8000-000000000001;00000000-0000-4000-8000-000000000002;' +
        '00000000-0000-4000-8000-000000000003;Voie fictive;',
    )
    expect(row.numero).toBe('')
    expect(row.id_ban_adresse).toBe('00000000-0000-4000-8000-000000000003')
  })

  it.each(['text', 'stream'])('preserves BAL 1.4 cells and indices from %s', async (input) => {
    const csv = `\uFEFF${legacyCsv}`
    const source = input === 'text' ? csv : Readable.from([csv])
    expect(await parseBalForBan(source)).toEqual([
      {
        __balRowIndex: 0,
        id_ban_commune: '',
        voie_nom: 'Voie fictive',
        numero: '0',
        long: '2.500',
        date_der_maj: '2026-01-02',
        certification_commune: '1',
        annexe: 'note\nmultiligne',
      },
    ])
  })

  it.each(['', 'voie_nom;numero\n'])('rejects a CSV without data rows', async (csv) => {
    await expect(parseBalForBan(csv)).rejects.toThrow('Aucune ligne parsée')
  })
})

const bal15Row = {
  id_ban_commune: '00000000-0000-4000-8000-000000000001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000000002',
  id_ban_adresse: '00000000-0000-4000-8000-000000000003',
  toponyme: 'Voie fictive',
  numero: '12',
  suffixe: 'bis',
  toponyme_bre: 'Hent faltaziek',
  long: '2.500',
  date_der_maj: '2026-01-02',
  cad_parcelles: '960010000AA0001|960010000AA0002',
  certification_commune: '1',
  annexe: 'note',
}

function csvFromRow(row: Record<string, string>) {
  return `${Object.keys(row).join(';')}\r\n${Object.values(row).join(';')}`
}

describe('BAL 1.5 adaptation', () => {
  it('produces the same internal cells for equivalent BAL 1.4 and 1.5 rows', async () => {
    const { toponyme, toponyme_bre, ...cells } = bal15Row
    const [legacy] = await parseBalForBan(
      csvFromRow({ ...cells, voie_nom: toponyme, voie_nom_bre: toponyme_bre }),
    )
    const [current] = await parseBalForBan(csvFromRow(bal15Row))
    const { toponyme: _name, toponyme_bre: _translation, ...internal } = current
    expect(internal).toEqual(legacy)
  })

  it.each(['toponyme', 'numero'])('rejects a missing required column %s', async (field) => {
    const cells: Record<string, string> = { ...bal15Row }
    delete cells[field]
    await expect(parseBalForBan(csvFromRow(cells))).rejects.toThrow(`BAL 1.5 : ${field} invalide`)
  })

  it.each(['id_ban_commune', 'id_ban_toponyme', 'id_ban_adresse'])(
    'keeps a missing identifier column %s for the writer to select persistence',
    async (field) => {
      const cells: Record<string, string> = { ...bal15Row }
      delete cells[field]
      expect((await parseBalForBan(csvFromRow(cells)))[0]).not.toHaveProperty(field)
    },
  )

  it.each(['', '0', '12', '99998', '99999'])(
    'accepts number %s with all, partial or no Ban-IDs',
    async (numero) => {
      for (const fields of [
        {},
        { id_ban_adresse: '' },
        { id_ban_commune: '', id_ban_toponyme: '', id_ban_adresse: '' },
      ]) {
        const cells = { ...bal15Row, ...fields, numero }
        expect((await parseBalForBan(csvFromRow(cells)))[0]).toMatchObject({
          ...cells,
          voie_nom: bal15Row.toponyme,
        })
      }
    },
  )

  it('ignores a superfluous invalid address ID with the toponym sentinel', async () => {
    expect(
      (
        await parseBalForBan(
          csvFromRow({ ...bal15Row, numero: '99999', id_ban_adresse: 'identifiant-ignore' }),
        )
      )[0].numero,
    ).toBe('99999')
  })

  it('accepts UUID versions supported by the UUID library without a version-4-only rule', async () => {
    const cells = { ...bal15Row, id_ban_adresse: '00000000-0000-7000-8000-000000000003' }
    expect((await parseBalForBan(csvFromRow(cells)))[0].id_ban_adresse).toBe(cells.id_ban_adresse)
  })

  it.each(['text', 'stream'])('adapts names while preserving cells from %s', async (input) => {
    const csv = `\uFEFF${csvFromRow(bal15Row)}`
    const rows = await parseBalForBan(input === 'text' ? csv : Readable.from([csv]))
    expect(rows).toEqual([
      {
        ...bal15Row,
        __balRowIndex: 0,
        voie_nom: bal15Row.toponyme,
        voie_nom_bre: bal15Row.toponyme_bre,
      },
    ])
    expect(rows[0]).not.toHaveProperty('cle_interop')
  })

  it('gives present BAL 1.5 columns priority without changing unrelated columns', async () => {
    const rows = await parseBalForBan(
      csvFromRow({
        ...bal15Row,
        voie_nom: 'Ancien nom',
        voie_nom_bre: 'Ancienne traduction',
        toponyme_bre: '',
        toponyme_information: 'Colonne annexe',
      }),
    )
    expect(rows[0]).toMatchObject({
      voie_nom: 'Voie fictive',
      voie_nom_bre: '',
      toponyme_information: 'Colonne annexe',
    })
    expect(rows[0]).not.toHaveProperty('voie_nom_information')
  })

  it('preserves multiple positions and global row indices', async () => {
    const csv = `${csvFromRow(bal15Row)}\r\n${Object.values({ ...bal15Row, long: '3.500' }).join(';')}`
    expect(await parseBalForBan(csv)).toEqual([
      { ...bal15Row, __balRowIndex: 0, voie_nom: 'Voie fictive', voie_nom_bre: 'Hent faltaziek' },
      {
        ...bal15Row,
        long: '3.500',
        __balRowIndex: 1,
        voie_nom: 'Voie fictive',
        voie_nom_bre: 'Hent faltaziek',
      },
    ])
  })

  it('accepts a toponym without an address identifier', async () => {
    const rows = await parseBalForBan(
      csvFromRow({ ...bal15Row, numero: '99999', id_ban_adresse: '' }),
    )
    expect(rows[0]).toMatchObject({ numero: '99999', id_ban_adresse: '', voie_nom: 'Voie fictive' })
  })

  it.each([
    ['id_ban_commune', 'commune-invalide'],
    ['id_ban_toponyme', 'toponyme-invalide'],
    ['id_ban_adresse', 'adresse-invalide'],
    ['toponyme', ''],
    ['toponyme', '   '],
    ['numero', '-1'],
    ['numero', '1.5'],
    ['numero', '100000'],
    ['numero', '12suffixe'],
    ['numero', '0x10'],
  ])('rejects invalid %s without falling back to BAL 1.4', async (field, value) => {
    await expect(
      parseBalForBan(csvFromRow({ ...bal15Row, [field]: value, voie_nom: 'Ancien nom' })),
    ).rejects.toThrow(`BAL 1.5 : ${field} invalide`)
  })

  it('rejects mismatched BAL 1.5 columns', async () => {
    await expect(parseBalForBan(`${csvFromRow(bal15Row)};extra`)).rejects.toThrow('CSV invalide')
  })

  it('propagates stream errors', async () => {
    const source = new Readable({
      read() {
        this.destroy(new Error('Lecture indisponible'))
      },
    })
    await expect(parseBalForBan(source)).rejects.toThrow('Lecture indisponible')
  })
})
