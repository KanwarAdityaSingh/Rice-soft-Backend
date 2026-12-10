export type ExempBucket =
  | 'inter_registered'
  | 'intra_registered'
  | 'inter_unregistered'
  | 'intra_unregistered';

export interface Gstr1ExempRow {
  description: string;
  nilRated: number;
  exempted: number;
  nonGst: number;
}

export interface Gstr1HsnRow {
  hsn: string;
  description: string;
  uqc: string;
  totalQuantity: number;
  totalValue: number;
  rate: number;
  taxableValue: number;
  integratedTax: number;
  centralTax: number;
  stateUtTax: number;
  cess: number;
}

export interface Gstr1DocsRow {
  natureOfDocument: string;
  srNoFrom: string;
  srNoTo: string;
  totalNumber: number;
  cancelled: number;
}

export interface Gstr1Summaries {
  exemp: {
    title: string;
    rows: Gstr1ExempRow[];
  };
  hsnB2b: {
    title: string;
    columns: string[];
    rows: Gstr1HsnRow[];
  };
  hsnB2c: {
    title: string;
    columns: string[];
    rows: Gstr1HsnRow[];
  };
  docs: {
    title: string;
    rows: Gstr1DocsRow[];
  };
}

export interface Gstr1Meta {
  gstin: string;
  calendarMonth: string;
  returnMonth: string;
  returnYearFy: string;
  confirmedDispatchCount: number;
  /** Posted credit notes dated in this return month */
  postedCreditNoteCount: number;
  documentCount: number;
  creditNoteDocumentCount: number;
}

export interface Gstr1Package {
  meta: Gstr1Meta;
  summaries: Gstr1Summaries;
  warnings: string[];
}

export interface Gstr1DispatchRow {
  id: string;
  status: 'confirmed' | 'cancelled';
  internal_invoice_number: string;
  dispatch_date: string | null;
  is_godown_transfer: boolean;
}