import { createHash, randomUUID } from 'crypto';
import { db } from '../../database/connection';
import type {
  LotImportActionItem,
  LotImportPlan,
  LotImportPreviewResult,
  LotImportPreviewSummary,
} from './lot-import.types';

export interface DbLotRow {
  id: string;
  lot_number: string;
  serial_number: number;
  batch_used: boolean;
  sales_used: boolean;
  dispatch_used: boolean;
}

const previewCache = new Map<
  string,
  { plan: LotImportPlan; fingerprint: string; expiresAt: number }
>();

const PREVIEW_TTL_MS = 60 * 60 * 1000;

export async function loadDbFingerprint(): Promise<string> {
  const result = await db.query<{
    count: string;
    max_updated: string | null;
    max_serial: string | null;
  }>(`
    SELECT COUNT(*)::text AS count,
           MAX(updated_at)::text AS max_updated,
           MAX(serial_number)::text AS max_serial
    FROM inward_slip_lots
  `);
  const row = result.rows[0];
  const payload = `${row?.count ?? 0}|${row?.max_updated ?? ''}|${row?.max_serial ?? ''}`;
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

export async function loadAllLotsForImport(): Promise<Map<string, DbLotRow>> {
  const result = await db.query<DbLotRow>(`
    SELECT isl.id,
           isl.lot_number,
           isl.serial_number::int AS serial_number,
           EXISTS(SELECT 1 FROM batch_lot_usage b WHERE b.lot_id = isl.id) AS batch_used,
           EXISTS(SELECT 1 FROM sales_sauda_lines s WHERE s.lot_id = isl.id) AS sales_used,
           EXISTS(
             SELECT 1 FROM invoice_dispatch_lines idl WHERE idl.lot_id = isl.id
           ) AS dispatch_used
    FROM inward_slip_lots isl
  `);

  const map = new Map<string, DbLotRow>();
  for (const row of result.rows) {
    map.set(row.lot_number, {
      ...row,
      serial_number: Number(row.serial_number),
      batch_used: Boolean(row.batch_used),
      sales_used: Boolean(row.sales_used),
      dispatch_used: Boolean(row.dispatch_used),
    });
  }
  return map;
}

export function buildLotImportPreview(
  plan: LotImportPlan,
  dbLots: Map<string, DbLotRow>,
  fingerprint: string
): LotImportPreviewResult {
  const requiredLotNumbers = new Set(plan.keepOrdered.map((r) => r.lotNumber));
  const deleteSet = new Set(plan.explicitDeleteLotNumbers);
  const required_actions: LotImportActionItem[] = [];

  const summary: LotImportPreviewSummary = {
    renumber: 0,
    delete: 0,
    noop: 0,
    extra_in_db: 0,
    blocked: 0,
  };

  let maxTargetSerial = 0;

  for (const row of plan.keepOrdered) {
    maxTargetSerial = Math.max(maxTargetSerial, row.targetSerial);
    const db = dbLots.get(row.lotNumber);
    if (!db) {
      required_actions.push({
        lot_id: null,
        lot_number: row.lotNumber,
        action: 'blocked_delete',
        from_serial: row.currentSerialFromSheet,
        to_serial: row.targetSerial,
        severity: 'error',
        message: 'Lot on sheet not found in database',
        batch_used: false,
        sales_used: false,
        dispatch_used: false,
      });
      summary.blocked++;
      continue;
    }

    if (deleteSet.has(row.lotNumber)) {
      required_actions.push({
        lot_id: db.id,
        lot_number: row.lotNumber,
        action: 'blocked_delete',
        from_serial: db.serial_number,
        to_serial: row.targetSerial,
        severity: 'error',
        message: 'Lot appears on both main sheet and EXTRA LOT DELETE',
        batch_used: db.batch_used,
        sales_used: db.sales_used,
        dispatch_used: db.dispatch_used,
      });
      summary.blocked++;
      continue;
    }

    if (db.serial_number === row.targetSerial) {
      summary.noop++;
      required_actions.push({
        lot_id: db.id,
        lot_number: row.lotNumber,
        action: 'noop',
        from_serial: db.serial_number,
        to_serial: row.targetSerial,
        severity: 'info',
        message: 'Serial already matches LOT NO REQUIRED',
        batch_used: db.batch_used,
        sales_used: db.sales_used,
        dispatch_used: db.dispatch_used,
      });
    } else {
      summary.renumber++;
      required_actions.push({
        lot_id: db.id,
        lot_number: row.lotNumber,
        action: 'renumber',
        from_serial: db.serial_number,
        to_serial: row.targetSerial,
        severity: 'info',
        message: `Renumber serial ${db.serial_number} → ${row.targetSerial}`,
        batch_used: db.batch_used,
        sales_used: db.sales_used,
        dispatch_used: db.dispatch_used,
      });
    }
  }

  for (const lotNumber of plan.explicitDeleteLotNumbers) {
    const db = dbLots.get(lotNumber);
    if (!db) {
      required_actions.push({
        lot_id: null,
        lot_number: lotNumber,
        action: 'delete',
        from_serial: null,
        to_serial: null,
        severity: 'warning',
        message: 'Delete sheet lot not in database (already removed)',
        batch_used: false,
        sales_used: false,
        dispatch_used: false,
      });
      continue;
    }

    const used = db.batch_used || db.sales_used || db.dispatch_used;
    if (used) {
      summary.blocked++;
      summary.delete++;
      required_actions.push({
        lot_id: db.id,
        lot_number: lotNumber,
        action: 'blocked_delete',
        from_serial: db.serial_number,
        to_serial: null,
        severity: 'error',
        message:
          'Cannot delete: lot is referenced by batch, sales, or dispatch' +
          (db.batch_used ? ' (batch)' : '') +
          (db.sales_used ? ' (sales)' : '') +
          (db.dispatch_used ? ' (dispatch)' : ''),
        batch_used: db.batch_used,
        sales_used: db.sales_used,
        dispatch_used: db.dispatch_used,
      });
    } else {
      summary.delete++;
      required_actions.push({
        lot_id: db.id,
        lot_number: lotNumber,
        action: 'delete',
        from_serial: db.serial_number,
        to_serial: null,
        severity: 'warning',
        message: `Delete lot at serial ${db.serial_number}`,
        batch_used: false,
        sales_used: false,
        dispatch_used: false,
      });
    }
  }

  for (const db of dbLots.values()) {
    if (requiredLotNumbers.has(db.lot_number) || deleteSet.has(db.lot_number)) {
      continue;
    }
    summary.extra_in_db++;
    required_actions.push({
      lot_id: db.id,
      lot_number: db.lot_number,
      action: 'extra_keep',
      from_serial: db.serial_number,
      to_serial: null,
      severity: 'warning',
      message:
        'In database but not on main sheet; apply can renumber after required lots if policy allows',
      batch_used: db.batch_used,
      sales_used: db.sales_used,
      dispatch_used: db.dispatch_used,
    });
  }

  const can_apply = summary.blocked === 0;

  const preview_token = randomUUID();
  const expires_at = new Date(Date.now() + PREVIEW_TTL_MS).toISOString();
  previewCache.set(preview_token, {
    plan,
    fingerprint,
    expiresAt: Date.now() + PREVIEW_TTL_MS,
  });

  required_actions.sort((a, b) => {
    const order = { error: 0, warning: 1, info: 2 };
    return order[a.severity] - order[b.severity];
  });

  return {
    preview_token,
    expires_at,
    db_fingerprint: fingerprint,
    summary,
    required_actions,
    can_apply,
    max_target_serial: maxTargetSerial,
  };
}

export function consumePreviewToken(
  token: string,
  fingerprint: string
): LotImportPlan | null {
  const entry = previewCache.get(token);
  previewCache.delete(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) return null;
  if (entry.fingerprint !== fingerprint) return null;
  return entry.plan;
}

export function purgeExpiredPreviews(): void {
  const now = Date.now();
  for (const [key, val] of previewCache.entries()) {
    if (val.expiresAt < now) previewCache.delete(key);
  }
}