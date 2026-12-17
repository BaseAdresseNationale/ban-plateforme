import Papa from 'papaparse'
import { validate as isUuid } from 'uuid'

import type { BalCsvRow, BalRow } from '@ban/rabbitmq'

const toponymColumn = /^toponyme(?:_[a-z]{3})?$/

function normalizeBal15Row(row: BalCsvRow, fields: string[], index: number): BalRow {
  const fail = (field: string) => {
    throw new Error(`BAL 1.5 : ${field} invalide à la ligne BAL ${index + 1}`)
  }
  for (const field of ['id_ban_commune', 'id_ban_toponyme']) {
    if (row[field] && (typeof row[field] !== 'string' || !isUuid(row[field]))) fail(field)
  }
  if (typeof row.toponyme !== 'string' || !row.toponyme.trim()) fail('toponyme')
  const rawNumber = typeof row.numero === 'string' ? row.numero.trim() : undefined
  const number = Number(rawNumber)
  if (
    typeof row.numero !== 'string' ||
    (rawNumber !== '' && !/^\d+$/.test(rawNumber ?? '')) ||
    !Number.isInteger(number) ||
    number < 0 ||
    number > 99_999
  ) {
    fail('numero')
  }
  if (
    number !== 99_999 &&
    row.id_ban_adresse &&
    (typeof row.id_ban_adresse !== 'string' || !isUuid(row.id_ban_adresse))
  ) {
    fail('id_ban_adresse')
  }
  const normalized: BalRow = { ...row }
  for (const field of fields) {
    if (toponymColumn.test(field)) normalized[field.replace(/^toponyme/, 'voie_nom')] = row[field]
  }
  return normalized
}

export function parseBalForBan(fileStreamOrCsvContent: NodeJS.ReadableStream | string) {
  const parsedRows: BalRow[] = []
  return new Promise<BalRow[]>((resolve, reject) => {
    Papa.parse<BalCsvRow>(fileStreamOrCsvContent, {
      worker: true,
      header: true,
      delimiter: ';',
      skipEmptyLines: true,
      beforeFirstChunk: (chunk) => chunk.replace(/^\uFEFF/, ''),
      step: (results, parser) => {
        try {
          const fields = results.meta.fields || []
          const bal15 = fields.some((field) => toponymColumn.test(field))
          if (bal15 && results.errors.length) {
            throw new Error(`BAL 1.5 : CSV invalide à la ligne BAL ${parsedRows.length + 1}`)
          }
          const row = bal15
            ? normalizeBal15Row(results.data, fields, parsedRows.length)
            : results.data
          parsedRows.push({ __balRowIndex: parsedRows.length, ...row })
        } catch (error) {
          reject(error)
          parser.abort()
        }
      },
      complete: () => {
        if (parsedRows.length === 0) reject(new Error('Aucune ligne parsée'))
        else resolve(parsedRows)
      },
      error: reject,
    })
  })
}

export default parseBalForBan
