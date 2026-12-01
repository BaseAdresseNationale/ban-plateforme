import type {
  ReportImportError,
  ReportImportFormat,
  ReportRecord,
  ReportStatus,
} from '@ban/shared-lib';

export type ReportPermission = 'submit' | 'read';
export interface ReportPrincipal {
  sourceId: string;
  permissions: ReportPermission[];
}
export type ReportAuthenticator = (token: string) => Promise<ReportPrincipal | null>;
export interface ReportSqlClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
export interface ReportImportJob {
  id: string;
  sourceId: string;
  format: ReportImportFormat;
  status: 'pending' | 'processing' | 'success' | 'partial' | 'error';
  total: number;
  accepted: number;
  errors: ReportImportError[];
  receivedAt: string;
  updatedAt: string;
}
export interface ReportRepository {
  createImport(input: {
    id: string;
    sourceId: string;
    format: ReportImportFormat;
    payload: string;
    receivedAt: string;
  }): Promise<ReportImportJob>;
  getImport(id: string, sourceId: string): Promise<ReportImportJob | null>;
  list(input: {
    communeInsee?: string;
    status?: ReportStatus;
    limit: number;
    cursor?: string;
  }): Promise<{ items: ReportRecord[]; nextCursor: string | null }>;
  get(id: string): Promise<ReportRecord | null>;
}
