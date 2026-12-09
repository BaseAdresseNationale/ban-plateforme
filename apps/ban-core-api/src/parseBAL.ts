import fs from 'node:fs/promises'
import Papa from 'papaparse'

import type { BalCsvRow } from '@ban/rabbitmq'

export async function parseBALFile(filePath: string): Promise<{ id: string; rows: BalCsvRow[] }> {
  const content = await fs.readFile(filePath, 'utf-8')
  return new Promise((resolve, reject) => {
    Papa.parse<BalCsvRow>(content, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => resolve({ id: Date.now().toString(), rows: results.data }),
      error: reject,
    })
  })
}
