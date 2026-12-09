import * as XLSX from 'xlsx';
import { db } from '../../database/connection';
import { saudaDAO } from '../../dao/sauda.dao';
import { ConflictError } from '../../utils/errors';
import { resolveGstStateName } from '../../constants/gst-state-codes';
import { parseLotImportWorkbook } from './lot-import.parser';
import {
  buildLotImportPreview,
  consumePreviewToken,
  loadAllLotsForImport,
  loadDbFingerprint,
  purgeExpiredPreviews,
} from './lot-import.reconcile';
import type {
  LotImportApplyRequest,
  LotImportApplyResult,
  LotImportPreviewResult,
} from './lot-import.types';

const SERIAL_OFFSET = 1_000_000;

export class LotImportService {
  async previewFromBuffer(buffer: Buffer): Promise<LotImportPreviewResult> {
    purgeExpiredPreviews();
    const plan = parseLotImportWorkbook(buffer);
    const [dbLots, fingerprint] = await Promise.all([
      loadAllLotsForImport(),
      loadDbFingerprint(),
    ]);
    return buildLotImportPreview(plan, dbLots, fingerprint);
  }

  async applyImport(
    body: LotImportApplyRequest,
    userId?: string
  ): Promise<LotImportApplyResult> {
    purgeExpiredPreviews();
    const fingerprint = await loadDbFingerprint();
    const plan = consumePreviewToken(body.preview_token, fingerprint);
    if (!plan) {
      throw new ConflictError(
        'Import preview expired or database changed since preview. Upload the file again.'
      );
    }

    const dbLots = await loadAllLotsForImport();
    const keepSet = new Set(plan.keepOrdered.map((r) => r.lotNumber));
    const deleteSet = new Set(plan.explicitDeleteLotNumbers);
    const maxTarget = Math.max(...plan.keepOrdered.map((r) => r.targetSerial), 0);

    const result = {
      renumbered: 0,
      deleted: 0,
      extras_renumbered: 0,
      skipped_blocked: 0,
    };

    const affectedSaudaIds = new Set<string>();

    await db.transaction(async (client) => {
      await client.query(
        `UPDATE inward_slip_lots SET serial_number = serial_number + $1`,
        [SERIAL_OFFSET]
      );

      for (const lotNumber of plan.explicitDeleteLotNumbers) {
        const row = dbLots.get(lotNumber);
        if (!row) continue;
        const used = row.batch_used || row.sales_used || row.dispatch_used;
        if (used) {
          if (body.skip_blocked_deletes) {
            result.skipped_blocked++;
            continue;
          }
          throw new ConflictError(`Cannot delete lot ${lotNumber}: still referenced downstream`);
        }
        const saudaRes = await client.query<{ sauda_id: string }>(
          `SELECT sauda_id FROM inward_slip_lots WHERE id = $1`,
          [row.id]
        );
        await client.query(`DELETE FROM inward_slip_lots WHERE id = $1`, [row.id]);
        if (saudaRes.rows[0]?.sauda_id) {
          affectedSaudaIds.add(saudaRes.rows[0].sauda_id);
        }
        result.deleted++;
      }

      for (const item of plan.keepOrdered) {
        const row = dbLots.get(item.lotNumber);
        if (!row) {
          throw new ConflictError(`Lot missing during apply: ${item.lotNumber}`);
        }
        await client.query(
          `UPDATE inward_slip_lots SET serial_number = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
          [item.targetSerial, userId ?? null, row.id]
        );
        if (row.serial_number !== item.targetSerial) {
          result.renumbered++;
        }
      }

      const extraPolicy = body.extra_lots_policy ?? 'keep_renumber_after';
      const extras = [...dbLots.values()]
        .filter((l) => !keepSet.has(l.lot_number) && !deleteSet.has(l.lot_number))
        .sort((a, b) => a.serial_number - b.serial_number);

      if (extraPolicy === 'keep_renumber_after') {
        let nextSerial = maxTarget + 1;
        for (const extra of extras) {
          const stillThere = await client.query<{ id: string }>(
            `SELECT id FROM inward_slip_lots WHERE id = $1`,
            [extra.id]
          );
          if (!stillThere.rows[0]) continue;
          await client.query(
            `UPDATE inward_slip_lots SET serial_number = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
            [nextSerial++, userId ?? null, extra.id]
          );
          result.extras_renumbered++;
        }
      } else {
        for (const extra of extras) {
          const stillThere = await client.query<{ id: string }>(
            `SELECT id FROM inward_slip_lots WHERE id = $1`,
            [extra.id]
          );
          if (!stillThere.rows[0]) continue;
          await client.query(
            `UPDATE inward_slip_lots SET serial_number = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
            [extra.serial_number, userId ?? null, extra.id]
          );
        }
      }
    });

    for (const saudaId of affectedSaudaIds) {
      await saudaDAO.recalculateReceivedWeight(saudaId);
    }

    return { applied: result };
  }

  async buildExportWorkbook(): Promise<Buffer> {
    const result = await db.query<{
      id: string;
      serial_number: number;
      lot_number: string;
      godown_gst_number: string | null;
      godown_name: string | null;
      rice_code_name: string | null;
      rice_type: string | null;
      party_name: string | null;
      no_of_bags: number;
      bag_weight: string | null;
      bill_weight: string;
      received_weight: string;
      rate: string;
      amount: string | null;
      kaanta_id: string | null;
      isp_slip: string | null;
      isp_date: string | null;
      created_at: Date;
    }>(`
      SELECT isl.id,
             isl.serial_number,
             isl.lot_number,
             g.gst_number AS godown_gst_number,
             g.name AS godown_name,
             rc.rice_code_name,
             isl.rice_type::text AS rice_type,
             isp.party_name,
             isl.no_of_bags,
             isl.bag_weight::text,
             isl.bill_weight::text,
             isl.received_weight::text,
             isl.rate::text,
             isl.amount::text,
             k.kaanta_id,
             isp.slip_number AS isp_slip,
             to_char(isp.date, 'YYYY-MM-DD') AS isp_date,
             isl.created_at
      FROM inward_slip_lots isl
      LEFT JOIN godowns g ON g.id = isl.godown_id
      LEFT JOIN rice_codes rc ON rc.rice_code_id = isl.rice_code_id
      LEFT JOIN kaantas k ON k.sauda_id = isl.sauda_id AND isl.lot_number = 'LOT-' || k.kaanta_id
      LEFT JOIN inward_slip_passes isp ON isp.id = k.inward_slip_pass_id
      ORDER BY isl.serial_number ASC, isl.lot_number ASC
    `);

    const formatGodown = (row: (typeof result.rows)[0]): string => {
      const gst = row.godown_gst_number?.trim();
      if (gst) {
        const state = resolveGstStateName(null, gst);
        return state ? `${gst} (${state})` : gst;
      }
      return row.godown_name ?? '';
    };

    const mainRows = result.rows.map((row) => ({
      'LOT NO REQUIRED': row.serial_number,
      'S. No.': row.serial_number,
      'ISP Slip No.': row.isp_slip ?? '',
      'ISP Date': row.isp_date ?? '',
      'Lot Number': row.lot_number,
      Godown: formatGodown(row),
      'Rice Code': row.rice_code_name ?? '',
      'Rice Type': row.rice_type ?? '',
      Party: row.party_name ?? '',
      Bags: row.no_of_bags,
      'Bag Weight (kg)': row.bag_weight ?? '',
      'Bill Weight (kg)': row.bill_weight,
      'Received Weight (kg)': row.received_weight,
      'Rate (₹/kg)': row.rate,
      'Amount (₹)': row.amount ?? '',
      Source: row.kaanta_id ? 'Kaanta / ISP' : 'Manual',
      'Kaanta ID': row.kaanta_id ?? '',
      'Created At': row.created_at.toISOString().slice(0, 10),
      'System Id': row.id,
    }));

    const wb = XLSX.utils.book_new();
    const mainSheet = XLSX.utils.json_to_sheet(mainRows);
    XLSX.utils.book_append_sheet(wb, mainSheet, 'lots-export');

    const deleteHeaders = [
      'S. No.',
      'ISP Slip No.',
      'ISP Date',
      'Lot Number',
      'Godown',
      'Rice Code',
      'Rice Type',
      'Party',
      'Bags',
      'Bag Weight (kg)',
      'Bill Weight (kg)',
      'Received Weight (kg)',
      'Rate (₹/kg)',
      'Amount (₹)',
      'Source',
      'Kaanta ID',
      'Created At',
    ];
    const deleteSheet = XLSX.utils.aoa_to_sheet([deleteHeaders]);
    XLSX.utils.book_append_sheet(wb, deleteSheet, 'EXTRA LOT DELETE');

    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }
}

export const lotImportService = new LotImportService();