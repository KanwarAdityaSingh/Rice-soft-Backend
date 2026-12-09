import * as XLSX from 'xlsx';
import { ValidationError } from '../../utils/errors';
import type { LotImportPlan, ParsedLotImportRow } from './lot-import.types';

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function columnIndex(headers: string[], ...candidates: string[]): number {
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    for (const c of candidates) {
      if (h === c || h.includes(c)) return i;
    }
  }
  return -1;
}

function parseIntCell(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function parseSheetRows(
  sheet: XLSX.WorkSheet,
  sheetLabel: string,
  options: { requireTargetSerial: boolean }
): ParsedLotImportRow[] {
  const matrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
    header: 1,
    defval: null,
    raw: true,
  });
  if (matrix.length < 2) {
    return [];
  }

  const headerRow = matrix[0].map((c) => normalizeHeader(c));
  const lotCol = columnIndex(headerRow, 'lot number');
  if (lotCol < 0) {
    throw new ValidationError(`${sheetLabel}: missing "Lot Number" column`);
  }

  const targetCol = columnIndex(headerRow, 'lot no required');
  const currentCol = columnIndex(headerRow, 's. no.', 's.no');

  const rows: ParsedLotImportRow[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r];
    if (!line || line.length === 0) continue;
    const lotNumber = String(line[lotCol] ?? '').trim();
    if (!lotNumber) continue;

    const targetSerial = targetCol >= 0 ? parseIntCell(line[targetCol]) : null;
    const currentSerialFromSheet = currentCol >= 0 ? parseIntCell(line[currentCol]) : null;

    if (options.requireTargetSerial && (targetSerial == null || targetSerial < 1)) {
      throw new ValidationError(
        `${sheetLabel} row ${r + 1}: invalid LOT NO REQUIRED for lot ${lotNumber}`
      );
    }

    rows.push({
      targetSerial: targetSerial ?? 0,
      currentSerialFromSheet,
      lotNumber,
    });
  }
  return rows;
}

function parseDeleteSheet(sheet: XLSX.WorkSheet | undefined, wb: XLSX.WorkBook): string[] {
  let deleteSheet = sheet;
  if (!deleteSheet) {
    const byName = wb.SheetNames.find((n) => normalizeHeader(n).includes('extra lot delete'));
    if (byName) deleteSheet = wb.Sheets[byName];
  }
  if (!deleteSheet) return [];

  const matrix = XLSX.utils.sheet_to_json<(string | number | null)[]>(deleteSheet, {
    header: 1,
    defval: null,
    raw: true,
  });
  if (matrix.length < 2) return [];

  const headerRow = matrix[0].map((c) => normalizeHeader(c));
  const lotCol = columnIndex(headerRow, 'lot number');
  if (lotCol < 0) return [];

  const lotNumbers: string[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r];
    const lotNumber = String(line?.[lotCol] ?? '').trim();
    if (lotNumber) lotNumbers.push(lotNumber);
  }
  return [...new Set(lotNumbers)];
}

export function parseLotImportWorkbook(buffer: Buffer): LotImportPlan {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  if (!wb.SheetNames.length) {
    throw new ValidationError('Workbook has no sheets');
  }

  const mainSheet = wb.Sheets[wb.SheetNames[0]];
  const keepOrdered = parseSheetRows(mainSheet, 'Main sheet', { requireTargetSerial: true });

  if (keepOrdered.length === 0) {
    throw new ValidationError('No lot rows found on the main sheet');
  }

  const serials = keepOrdered.map((r) => r.targetSerial);
  const serialSet = new Set(serials);
  if (serialSet.size !== serials.length) {
    const seen = new Set<number>();
    const dups: number[] = [];
    for (const s of serials) {
      if (seen.has(s)) dups.push(s);
      seen.add(s);
    }
    throw new ValidationError(
      `Duplicate LOT NO REQUIRED values on main sheet: ${[...new Set(dups)].join(', ')}`
    );
  }

  const lotSet = new Set(keepOrdered.map((r) => r.lotNumber));
  if (lotSet.size !== keepOrdered.length) {
    throw new ValidationError('Duplicate Lot Number values on main sheet');
  }

  const deleteSheet =
    wb.SheetNames.length > 1 ? wb.Sheets[wb.SheetNames[1]] : undefined;
  const explicitDeleteLotNumbers = parseDeleteSheet(deleteSheet, wb);

  return {
    keepOrdered: keepOrdered.sort((a, b) => a.targetSerial - b.targetSerial),
    explicitDeleteLotNumbers,
    parsedAt: new Date().toISOString(),
  };
}