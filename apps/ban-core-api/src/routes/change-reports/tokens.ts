import { nanoid } from 'nanoid'

import { reportTokenHash } from './auth.js'
import type { ReportPermission, ReportSqlClient } from './types.js'

export interface ReportSourceConfiguration {
  id: string
  label: string
  permissions: ReportPermission[]
}

export const reportSourceConfiguration = (value: unknown): ReportSourceConfiguration[] => {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw new Error('Expected between 1 and 100 report sources')
  }
  const ids = new Set<string>()
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid report source')
    }
    const source = item as Record<string, unknown>
    if (
      Object.keys(source).some((key) => !['id', 'label', 'permissions'].includes(key)) ||
      typeof source.id !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,127}$/.test(source.id) ||
      ids.has(source.id) ||
      typeof source.label !== 'string' ||
      !source.label.trim() ||
      source.label.length > 255 ||
      !Array.isArray(source.permissions) ||
      !source.permissions.length ||
      source.permissions.some((permission) => permission !== 'submit' && permission !== 'read')
    ) {
      throw new Error('Invalid report source configuration')
    }
    ids.add(source.id)
    return {
      id: source.id,
      label: source.label,
      permissions: [...new Set(source.permissions)] as ReportPermission[],
    }
  })
}

// The caller owns the transaction and the one-time secure delivery of the returned secrets.
export const provisionReportTokens = async (
  sql: ReportSqlClient,
  sources: ReportSourceConfiguration[],
  generate: () => string = () => nanoid(32),
) => {
  const configured = reportSourceConfiguration(sources)
  const issued: { sourceId: string; token: string; permissions: ReportPermission[] }[] = []
  const tokens = new Set<string>()
  for (const source of configured) {
    const token = generate()
    if (!/^[A-Za-z0-9_-]{32}$/.test(token) || tokens.has(token)) {
      throw new Error('Token generation failed')
    }
    tokens.add(token)
    await sql.query(
      `
      INSERT INTO ban.report_source (id, label, active) VALUES ($1, $2, true)
      ON CONFLICT (id) DO NOTHING
    `,
      [source.id, source.label],
    )
    const { rows } = await sql.query('SELECT active FROM ban.report_source WHERE id = $1', [
      source.id,
    ])
    if (rows[0]?.active !== true) throw new Error('Cannot provision an inactive source')
    await sql.query(
      `
      INSERT INTO ban.report_token (token_hash, source_id, permissions, active)
      VALUES ($1, $2, $3, true)
    `,
      [reportTokenHash(token), source.id, source.permissions],
    )
    issued.push({ sourceId: source.id, token, permissions: source.permissions })
  }
  return issued
}
