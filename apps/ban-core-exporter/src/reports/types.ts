import type { Entity, ReportRecord } from '@ban/shared-lib';

import type { ExportStorageOutput } from '../export/types.js';

export const REPORT_EXPORT_FORMAT = 'ban-change-reports';
export const REPORT_EXPORT_VERSION = '1.0';
export const REPORT_EXPORT_FETCH_SIZE = 500;

export interface ReportExportCommand {
  id: string;
  sourceId: string;
  exportType: 'full' | 'diff';
  departments: string[];
}

export interface ReportExportRow extends Record<string, unknown> {
  id: string;
  import_id: string;
  source_id: string;
  type: ReportRecord['type'];
  target_id: string;
  district_id: string;
  operation: ReportRecord['operation'];
  status: ReportRecord['status'];
  author: string | null;
  external_ref: string | null;
  reported_at: Date | string | null;
  received_at: Date | string;
  received_cursor: string;
  updated_at: Date | string;
  revision: number;
  changes: Entity;
  submitted_changes?: Entity;
  base: Entity | null;
  proposal: Entity | null;
  current: Entity | null;
  position_mode: 'main' | 'all' | null;
  sort_rank: number;
}

export interface ReportExportStats {
  count: number;
  pending: number;
  obsolete: number;
  conflict: number;
}

export interface ReportExportResult {
  output: ExportStorageOutput;
  stats: ReportExportStats;
  snapshotAt: string;
}

export interface ReportQueryResult<Row extends Record<string, unknown> = Record<string, unknown>> {
  rows: Row[];
  rowCount?: number | null;
}

export interface ReportExportClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string, values?: unknown[],
  ): Promise<ReportQueryResult<Row>>;
  release(destroy?: boolean): void;
}

export interface ReportExportPool {
  connect(): Promise<ReportExportClient>;
}
