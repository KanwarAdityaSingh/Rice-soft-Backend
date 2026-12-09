import * as XLSX from 'xlsx';
import type { Gstr1Package, Gstr1HsnRow } from './gstr1.types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Apply Excel number format 0.00 on numeric cells in given rows/columns (1-based). */
function applyDecimalCellFormat(
  ws: XLSX.WorkSheet,
  dataStartRow1Based: number,
  dataEndRow1Based: number,
  cols1Based: number[]
): void {
  for (let r = dataStartRow1Based; r <= dataEndRow1Based; r++) {
    for (const c of cols1Based) {
      const ref = XLSX.utils.encode_cell({ r: r - 1, c: c - 1 });
      const cell = ws[ref];
      if (cell && cell.t === 'n') {
        cell.v = round2(cell.v as number);
        cell.z = '0.00';
      }
    }
  }
}

function aoaFromHsn(rows: Gstr1HsnRow[]): (string | number)[][] {
  return rows.map((r) => [
    r.hsn,
    r.description,
    r.uqc,
    round2(r.totalQuantity),
    round2(r.totalValue),
    round2(r.rate),
    round2(r.taxableValue),
    round2(r.integratedTax),
    round2(r.centralTax),
    round2(r.stateUtTax),
    round2(r.cess),
  ]);
}

export function buildGstr1ExcelBuffer(pkg: Gstr1Package): Buffer {
  const wb = XLSX.utils.book_new();

  const exempAoa: (string | number)[][] = [
    [pkg.summaries.exemp.title, '', '', ''],
    ['', '', '', ''],
    ['', '', '', ''],
    [
      'Description',
      'Nil Rated Supplies',
      'Exempted (other than nil rated/non GST supply )',
      'Non-GST supplies',
    ],
    ...pkg.summaries.exemp.rows.map((r) => [
      r.description,
      round2(r.nilRated),
      round2(r.exempted),
      round2(r.nonGst),
    ]),
  ];
  const exempSheet = XLSX.utils.aoa_to_sheet(exempAoa);
  const exempDataEnd = 4 + pkg.summaries.exemp.rows.length;
  applyDecimalCellFormat(exempSheet, 5, exempDataEnd, [2, 3, 4]);
  XLSX.utils.book_append_sheet(wb, exempSheet, 'exemp');

  const hsnHeaderRow = [
    'HSN',
    'Description',
    'UQC',
    'Total Quantity',
    'Total Value',
    'Rate',
    'Taxable Value',
    'Integrated Tax Amount',
    'Central Tax Amount',
    'State/UT Tax Amount',
    'Cess Amount',
  ];

  for (const { sheetName, block } of [
    { sheetName: 'hsn(b2b)', block: pkg.summaries.hsnB2b },
    { sheetName: 'hsn(b2c)', block: pkg.summaries.hsnB2c },
  ] as const) {
    const aoa: (string | number)[][] = [
      [block.title, '', '', '', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
      hsnHeaderRow,
      ...aoaFromHsn(block.rows),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const hsnDataEnd = 4 + block.rows.length;
    if (block.rows.length > 0) {
      applyDecimalCellFormat(ws, 5, hsnDataEnd, [4, 5, 6, 7, 8, 9, 10, 11]);
    }
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }

  const docs = pkg.summaries.docs;
  const docsAoa: (string | number)[][] = [
    [docs.title, '', '', '', ''],
    ['', '', '', 'Total Number', 'Total Cancelled'],
    ['', '', '', '', ''],
    ['Nature of Document', 'Sr. No. From', 'Sr. No. To', 'Total Number', 'Cancelled'],
    ...docs.rows.map((r) => [
      r.natureOfDocument,
      r.srNoFrom,
      r.srNoTo,
      r.totalNumber,
      r.cancelled,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(docsAoa), 'docs');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const MONTH_NAMES = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

export function gstr1ExportFilename(pkg: Gstr1Package): string {
  const [y, m] = pkg.meta.calendarMonth.split('-').map((x) => parseInt(x, 10));
  const mon = MONTH_NAMES[m! - 1] ?? 'UNK';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getDate())}${pad(now.getMonth() + 1)}${now.getFullYear()}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${pkg.meta.gstin}_GSTR1_${mon}-${y}_${stamp}.xlsx`;
}