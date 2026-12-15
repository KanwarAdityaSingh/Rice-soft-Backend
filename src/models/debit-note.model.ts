import type { DebitNoteStatus, DebitNoteType } from '../constants/debit-note';

export interface DebitNote {
  id: string;
  invoice_dispatch_id: string;
  sales_sauda_id: string;
  debit_note_number: string;
  debit_note_date: Date | string | null;
  financial_year: string;
  serial_number: number;
  debit_note_type: DebitNoteType;
  status: DebitNoteStatus;
  reason: string;
  source_type: string | null;
  source_bulk_payment_reference: string | null;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_debit_amount: number;
  posted_at: Date | null;
  posted_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  edit_reason: string | null;
  created_at: Date;
  updated_at: Date;
  created_by: string | null;
  updated_by: string | null;
}

export interface CreateDebitNoteHeaderDTO {
  invoice_dispatch_id: string;
  sales_sauda_id: string;
  debit_note_number: string;
  debit_note_date?: string | Date | null;
  financial_year: string;
  serial_number: number;
  debit_note_type: DebitNoteType;
  reason: string;
  source_type?: string | null;
  source_bulk_payment_reference?: string | null;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_debit_amount: number;
  created_by?: string;
}

export interface DebitNoteListFilters {
  invoiceDispatchId?: string;
  status?: DebitNoteStatus;
  debitNoteType?: DebitNoteType;
  financialYear?: string;
  partyId?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  pagination?: { limit: number; offset: number };
}

export interface DebitNoteListRow extends DebitNote {
  invoice_number: string | null;
  invoice_date: string | null;
  party_name: string | null;
  party_phone: string | null;
}

export interface DebitNoteCouponLineInput {
  coupon_id?: string;
  redemption_id?: string;
  serial_number: string;
  code: string;
  taxable_amount: number;
}

export interface DebitNoteGoodsLineInput {
  invoice_dispatch_line_id: string;
  product_alias?: string | null;
  brand?: string | null;
  hsn_code?: string | null;
  quantity?: number;
  debit_taxable_input?: number | null;
}

export interface CreateDebitNoteRequest {
  invoice_dispatch_id: string;
  debit_note_type: DebitNoteType;
  debit_note_date?: string | null;
  reason: string;
  coupon_lines?: DebitNoteCouponLineInput[];
  goods_lines?: DebitNoteGoodsLineInput[];
}

export interface UpdateDebitNoteHeaderDTO {
  debit_note_date?: string | Date | null;
  financial_year?: string;
  debit_note_type?: DebitNoteType;
  reason?: string;
  taxable_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  total_debit_amount?: number;
  edit_reason?: string | null;
  updated_by?: string;
}

export interface UpdateDebitNoteRequest {
  debit_note_type?: DebitNoteType;
  debit_note_date?: string | null;
  reason?: string;
  edit_reason: string;
  coupon_lines?: DebitNoteCouponLineInput[];
  goods_lines?: DebitNoteGoodsLineInput[];
}