import { z } from 'zod'

import { reportUuid } from '@ban/shared-lib'

import type { ReportExportCommand } from './types.js'

const commandSchema = z
  .object({
    id: reportUuid,
    sourceId: z.string().min(1).max(128),
    exportType: z.enum(['full', 'diff']),
    departments: z
      .array(z.string().regex(/^(?:[0-9]{2,3}|2[AB])$/))
      .min(1)
      .max(10),
  })
  .strict()

export class InvalidReportExportCommand extends Error {
  constructor() {
    super('Invalid report export command')
    this.name = 'InvalidReportExportCommand'
  }
}

export const parseReportExportCommand = (input: unknown): ReportExportCommand => {
  let value = input
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) > 4096) throw new InvalidReportExportCommand()
    try {
      value = JSON.parse(value)
    } catch {
      throw new InvalidReportExportCommand()
    }
  }
  const parsed = commandSchema.safeParse(value)
  if (!parsed.success) throw new InvalidReportExportCommand()
  return { ...parsed.data, departments: [...new Set(parsed.data.departments)].sort() }
}
