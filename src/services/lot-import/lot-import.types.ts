export type LotImportAction =
  | 'noop'
  | 'renumber'
  | 'delete'
  | 'extra_keep'
  | 'extra_delete'
  | 'blocked_delete';

export type LotImportSeverity = 'info' | 'warning' | 'error';

export interface ParsedLotImportRow {
  targetSerial: number;
  currentSerialFromSheet: number | null;
  lotNumber: string;
}

export interface LotImportPlan {
  keepOrdered: ParsedLotImportRow[];
  explicitDeleteLotNumbers: string[];
  parsedAt: string;
}

export interface LotImportActionItem {
  lot_id: string | null;
  lot_number: string;
  action: LotImportAction;
  from_serial: number | null;
  to_serial: number | null;
  severity: LotImportSeverity;
  message: string;
  batch_used: boolean;
  sales_used: boolean;
  dispatch_used: boolean;
}

export interface LotImportPreviewSummary {
  renumber: number;
  delete: number;
  noop: number;
  extra_in_db: number;
  blocked: number;
}

export interface LotImportPreviewResult {
  preview_token: string;
  expires_at: string;
  db_fingerprint: string;
  summary: LotImportPreviewSummary;
  required_actions: LotImportActionItem[];
  can_apply: boolean;
  max_target_serial: number;
}

export type LotImportExtraPolicy = 'keep_renumber_after' | 'unchanged';

export interface LotImportApplyRequest {
  preview_token: string;
  extra_lots_policy?: LotImportExtraPolicy;
  skip_blocked_deletes?: boolean;
}

export interface LotImportApplyResult {
  applied: {
    renumbered: number;
    deleted: number;
    extras_renumbered: number;
    skipped_blocked: number;
  };
}