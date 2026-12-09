import type {
  Gstr1ExempRow,
  Gstr1HsnRow,
  Gstr1Package,
  Gstr1Summaries,
} from './gstr1.types';

/** GST display convention: two decimal places as string (e.g. "12124189.00"). */
export function gstr1DecimalString(n: number): string {
  const v = Math.round(n * 100) / 100;
  return v.toFixed(2);
}

export interface Gstr1ExempRowResponse {
  description: string;
  nilRated: string;
  exempted: string;
  nonGst: string;
}

export interface Gstr1HsnRowResponse {
  hsn: string;
  description: string;
  uqc: string;
  totalQuantity: string;
  totalValue: string;
  rate: string;
  taxableValue: string;
  integratedTax: string;
  centralTax: string;
  stateUtTax: string;
  cess: string;
}

export interface Gstr1PackageResponse {
  meta: Gstr1Package['meta'];
  summaries: {
    exemp: { title: string; rows: Gstr1ExempRowResponse[] };
    hsnB2b: { title: string; columns: string[]; rows: Gstr1HsnRowResponse[] };
    hsnB2c: { title: string; columns: string[]; rows: Gstr1HsnRowResponse[] };
    docs: Gstr1Summaries['docs'];
  };
  warnings: string[];
}

function mapExempRow(row: Gstr1ExempRow): Gstr1ExempRowResponse {
  return {
    description: row.description,
    nilRated: gstr1DecimalString(row.nilRated),
    exempted: gstr1DecimalString(row.exempted),
    nonGst: gstr1DecimalString(row.nonGst),
  };
}

function mapHsnRow(row: Gstr1HsnRow): Gstr1HsnRowResponse {
  return {
    hsn: row.hsn,
    description: row.description,
    uqc: row.uqc,
    totalQuantity: gstr1DecimalString(row.totalQuantity),
    totalValue: gstr1DecimalString(row.totalValue),
    rate: gstr1DecimalString(row.rate),
    taxableValue: gstr1DecimalString(row.taxableValue),
    integratedTax: gstr1DecimalString(row.integratedTax),
    centralTax: gstr1DecimalString(row.centralTax),
    stateUtTax: gstr1DecimalString(row.stateUtTax),
    cess: gstr1DecimalString(row.cess),
  };
}

export function toGstr1ApiPackage(pkg: Gstr1Package): Gstr1PackageResponse {
  return {
    meta: pkg.meta,
    summaries: {
      exemp: {
        title: pkg.summaries.exemp.title,
        rows: pkg.summaries.exemp.rows.map(mapExempRow),
      },
      hsnB2b: {
        title: pkg.summaries.hsnB2b.title,
        columns: pkg.summaries.hsnB2b.columns,
        rows: pkg.summaries.hsnB2b.rows.map(mapHsnRow),
      },
      hsnB2c: {
        title: pkg.summaries.hsnB2c.title,
        columns: pkg.summaries.hsnB2c.columns,
        rows: pkg.summaries.hsnB2c.rows.map(mapHsnRow),
      },
      docs: pkg.summaries.docs,
    },
    warnings: pkg.warnings,
  };
}