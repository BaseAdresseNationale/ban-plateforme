import Papa from 'papaparse'

import type { BalCsvRow, BalRow } from '@ban/rabbitmq'

export async function parseBalForBan(fileStreamOrCsvContent: NodeJS.ReadableStream | string) {
  const parsedRows: BalRow[] = []
  let rowCount = 0

  try {
    // TODO : Check if fileStreamOrCsvContent is a BAN file or a CSV BAN availablecontent

    await new Promise<void>((resolve, reject) => {
      Papa.parse<BalCsvRow>(fileStreamOrCsvContent, {
        worker: true,
        header: true,
        delimiter: ';',
        skipEmptyLines: true,
        beforeFirstChunk: (chunk) => {
          // Remove BOM (Byte Order Mark) if present
          if (typeof chunk !== 'string') {
            return chunk
          }
          // Remove BOM if present
          // This is useful if the CSV file starts with a BOM character
          // which can happen with some CSV exports
          // https://stackoverflow.com/questions/1293147/remove-bom-from-string-in-javascript
          return chunk.replace(/^\uFEFF/, '')
        },
        step: (results, _parser) => {
          const row = results.data
          parsedRows.push({
            __balRowIndex: rowCount, // Add row index to each row
            ...row,
          })
          rowCount++ // Increment row count for each row
        },
        complete: (_result) => {
          console.log(rowCount, 'lignes parsées') // TODO: Only for debug
          if (rowCount === 0) {
            console.error('Aucune ligne parsée. Vérifiez le fichier CSV.')
            reject(new Error('Aucune ligne parsée'))
            return
          }
          resolve()
        },
        error: reject,
      })
    })
  } catch (error) {
    console.error('Erreur lors du parsing du fichier CSV:', error)
    throw error
  }

  return parsedRows
}

export default parseBalForBan
